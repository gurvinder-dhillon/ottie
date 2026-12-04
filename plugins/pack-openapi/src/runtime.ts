// SPDX-License-Identifier: Apache-2.0
// Runtime activity generator for OpenAPI 3.x specs (PH1-T12, CAP-25), reusing flow secrets via the `secrets` service.

import { defineActivity, definePlugin, z } from "@taskwright/protocol";
import type { ActivityContext, ActivityDefinition, DefinedPlugin, SecretStoreProvider } from "@taskwright/protocol";
import { jsonSchemaToZod, parseOpenApiSpec, toActivityId } from "./spec.js";
import type { OpenApiOperation, OpenApiParameter, ParsedOpenApiSpec } from "./spec.js";

export type OpenApiAuthConfig =
  | { readonly type: "bearer"; readonly secret: string }
  | { readonly type: "apiKey"; readonly in: "header" | "query"; readonly name: string; readonly secret: string }
  | { readonly type: "basic"; readonly usernameSecret: string; readonly passwordSecret: string };

export interface OpenApiPackOptions {
  /** Activity namespace prefix, e.g. `"billing"` -> `"billing.createInvoice"`. */
  readonly namespace: string;
  /** Parsed OpenAPI spec or raw OpenAPI 3.x JSON object. */
  readonly spec: ParsedOpenApiSpec | Record<string, unknown>;
  /** Base URL override (defaults to `spec.servers[0].url`). */
  readonly baseUrl?: string;
  /** Authentication reusing flow secrets from the kernel's `secrets` service (Threat Model T1). */
  readonly auth?: OpenApiAuthConfig;
  /** Static non-secret headers included on every request. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Request timeout in ms (default: 30_000). */
  readonly timeoutMs?: number;
  /** Optional custom `fetch` implementation (defaults to global `fetch`). */
  readonly fetchImpl?: typeof fetch;
}

export interface OpenApiCallResult<T = unknown> {
  readonly status: number;
  readonly data: T;
  readonly headers: Readonly<Record<string, string>>;
}

function buildParamGroupSchema(params: readonly OpenApiParameter[]): z.ZodType | undefined {
  if (params.length === 0) return undefined;
  const shape: Record<string, z.ZodType> = {};
  for (const p of params) {
    const field = jsonSchemaToZod(p.schema);
    shape[p.name] = p.required ? field : field.optional();
  }
  return z.object(shape);
}

function buildOperationInputSchema(op: OpenApiOperation): z.ZodType {
  const pathParams = op.parameters.filter((p) => p.in === "path");
  const queryParams = op.parameters.filter((p) => p.in === "query");
  const headerParams = op.parameters.filter((p) => p.in === "header");

  const shape: Record<string, z.ZodType> = {
    baseUrl: z.string().url().optional(),
  };

  const pathSchema = buildParamGroupSchema(pathParams);
  if (pathSchema) shape["path"] = pathSchema;

  const querySchema = buildParamGroupSchema(queryParams);
  if (querySchema) {
    shape["query"] = queryParams.some((p) => p.required) ? querySchema : querySchema.optional();
  }

  const headerSchema = buildParamGroupSchema(headerParams);
  if (headerSchema) {
    shape["headers"] = headerParams.some((p) => p.required) ? headerSchema : headerSchema.optional();
  }

  if (op.requestBodySchema) {
    const bodySchema = jsonSchemaToZod(op.requestBodySchema);
    shape["body"] = op.requestBodyRequired ? bodySchema : bodySchema.optional();
  }

  return z.object(shape);
}

function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  return out;
}

function resolveSecretService(ctx: ActivityContext): SecretStoreProvider {
  const svc = ctx.services.get("secrets") as unknown as SecretStoreProvider | undefined;
  if (!svc || typeof svc.resolve !== "function") {
    throw new Error('OpenAPI auth requires a registered "secrets" service in the Taskwright kernel');
  }
  return svc;
}

async function applyAuth(
  auth: OpenApiAuthConfig | undefined,
  ctx: ActivityContext,
  headers: Record<string, string>,
  url: URL,
): Promise<string[]> {
  if (!auth) return [];
  const secrets = resolveSecretService(ctx);
  const resolvedValues: string[] = [];

  if (auth.type === "bearer") {
    const token = await secrets.resolve(auth.secret);
    resolvedValues.push(token);
    headers["authorization"] = `Bearer ${token}`;
  } else if (auth.type === "apiKey") {
    const key = await secrets.resolve(auth.secret);
    resolvedValues.push(key);
    if (auth.in === "header") {
      headers[auth.name.toLowerCase()] = key;
    } else {
      url.searchParams.set(auth.name, key);
    }
  } else if (auth.type === "basic") {
    const [user, pass] = await Promise.all([
      secrets.resolve(auth.usernameSecret),
      secrets.resolve(auth.passwordSecret),
    ]);
    const encoded = Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
    resolvedValues.push(user, pass, encoded);
    headers["authorization"] = `Basic ${encoded}`;
  }

  return resolvedValues;
}

function interpolatePath(template: string, pathParams: Readonly<Record<string, unknown>> | undefined): string {
  return template.replace(/\{([^}]+)\}/g, (_match, key: string) => {
    const val = pathParams?.[key];
    if (val === undefined || val === null) {
      throw new Error(`Missing required path parameter "${key}" for "${template}"`);
    }
    return encodeURIComponent(String(val));
  });
}

function isParsedSpec(spec: ParsedOpenApiSpec | Record<string, unknown>): spec is ParsedOpenApiSpec {
  return Array.isArray((spec as ParsedOpenApiSpec).operations);
}

/**
 * Generates typed Taskwright `ActivityDefinition`s for every operation in an OpenAPI 3.x spec.
 */
export function createOpenApiActivities(options: OpenApiPackOptions): ActivityDefinition[] {
  const parsed = isParsedSpec(options.spec) ? options.spec : parseOpenApiSpec(options.spec);
  const defaultBaseUrl = options.baseUrl ?? parsed.serverUrl;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;

  return parsed.operations.map((op) => {
    const inputSchema = buildOperationInputSchema(op);
    const dataSchema = op.responseSchema ? jsonSchemaToZod(op.responseSchema) : z.unknown();
    const outputSchema = z.object({
      status: z.number().int(),
      data: dataSchema,
      headers: z.record(z.string(), z.string()),
    });

    const activityId = toActivityId(options.namespace, op.operationId);

    return defineActivity({
      id: activityId,
      description: op.summary ?? op.description ?? `${op.method.toUpperCase()} ${op.path}`,
      input: inputSchema,
      output: outputSchema,
      async run(rawInput, ctx): Promise<OpenApiCallResult> {
        const input = rawInput as {
          baseUrl?: string;
          path?: Record<string, unknown>;
          query?: Record<string, unknown>;
          headers?: Record<string, unknown>;
          body?: unknown;
        };

        const base = input.baseUrl ?? defaultBaseUrl;
        if (!base) {
          throw new Error(`No baseUrl configured for OpenAPI operation "${options.namespace}.${op.operationId}"`);
        }

        const resolvedPath = interpolatePath(op.path, input.path);
        const normalizedBase = base.endsWith("/") ? base.slice(0, -1) : base;
        const normalizedPath = resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`;
        const url = new URL(`${normalizedBase}${normalizedPath}`);

        if (input.query) {
          for (const [k, v] of Object.entries(input.query)) {
            if (v !== undefined && v !== null) {
              url.searchParams.set(k, String(v));
            }
          }
        }

        const headers: Record<string, string> = { accept: "application/json" };
        if (options.defaultHeaders) {
          for (const [k, v] of Object.entries(options.defaultHeaders)) {
            headers[k.toLowerCase()] = v;
          }
        }
        if (input.headers) {
          for (const [k, v] of Object.entries(input.headers)) {
            if (v !== undefined && v !== null) {
              headers[k.toLowerCase()] = String(v);
            }
          }
        }

        const secretValues = await applyAuth(options.auth, ctx, headers, url);

        let body: string | undefined;
        if (input.body !== undefined && op.method !== "get" && op.method !== "head") {
          headers["content-type"] = headers["content-type"] ?? "application/json";
          body = JSON.stringify(input.body);
        }

        const response = await fetchFn(url, {
          method: op.method.toUpperCase(),
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const rawText = await response.text();
        const contentType = response.headers.get("content-type") ?? "";
        let data: unknown = rawText.length === 0 ? null : rawText;
        if (rawText.length > 0 && contentType.includes("application/json")) {
          try {
            data = JSON.parse(rawText) as unknown;
          } catch {
            data = rawText;
          }
        }

        if (!response.ok) {
          const safeSnippet = scrubSecrets(rawText.slice(0, 300), secretValues);
          throw new Error(
            `OpenAPI ${op.method.toUpperCase()} ${op.path} failed with HTTP ${response.status}${safeSnippet ? `: ${safeSnippet}` : ""}`,
          );
        }

        const respHeaders: Record<string, string> = {};
        response.headers.forEach((val, key) => {
          const lower = key.toLowerCase();
          if (lower === "set-cookie" || lower === "authorization") return;
          respHeaders[lower] = scrubSecrets(val, secretValues);
        });

        return {
          status: response.status,
          data,
          headers: respHeaders,
        };
      },
    });
  });
}

/** Creates a Taskwright activity-pack plugin registering every operation in an OpenAPI 3.x spec. */
export function createOpenApiPlugin(options: OpenApiPackOptions): DefinedPlugin {
  const activities = createOpenApiActivities(options);
  return definePlugin({
    id: `pack-openapi-${options.namespace}`,
    version: "0.1.0",
    provides: { activities },
  });
}
