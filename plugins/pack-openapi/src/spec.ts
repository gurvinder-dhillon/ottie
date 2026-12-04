// SPDX-License-Identifier: Apache-2.0
// OpenAPI 3.x parser, local `$ref` resolver, and JSON Schema -> Zod compiler (PH1-T12, CAP-25).

import { readFileSync } from "node:fs";
import { z } from "@taskwright/protocol";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete" | "head";

const HTTP_METHODS: readonly HttpMethod[] = ["get", "post", "put", "patch", "delete", "head"];

export interface JsonSchemaObject {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  readonly properties?: Readonly<Record<string, JsonSchemaObject>>;
  readonly required?: readonly string[];
  readonly items?: JsonSchemaObject;
  readonly additionalProperties?: boolean | JsonSchemaObject;
  readonly nullable?: boolean;
  readonly description?: string;
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required?: boolean;
  readonly description?: string;
  readonly schema?: JsonSchemaObject;
}

export interface OpenApiOperation {
  readonly operationId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary?: string;
  readonly description?: string;
  readonly parameters: readonly OpenApiParameter[];
  readonly requestBodySchema?: JsonSchemaObject;
  readonly requestBodyRequired: boolean;
  readonly responseSchema?: JsonSchemaObject;
}

export interface ParsedOpenApiSpec {
  readonly title: string;
  readonly version: string;
  readonly serverUrl?: string;
  readonly operations: readonly OpenApiOperation[];
  readonly schemas: Readonly<Record<string, JsonSchemaObject>>;
}

function resolvePointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    throw new Error(`Only local OpenAPI $ref pointers (#/...) are supported, got "${ref}"`);
  }
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = root;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || !(part in (cur as Record<string, unknown>))) {
      throw new Error(`Unresolved OpenAPI $ref "${ref}"`);
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function derefSchema(
  schema: JsonSchemaObject | undefined,
  root: Record<string, unknown>,
  seen = new Set<string>(),
): JsonSchemaObject | undefined {
  if (!schema) return undefined;
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return {};
    const nextSeen = new Set(seen);
    nextSeen.add(schema.$ref);
    const target = resolvePointer(root, schema.$ref) as JsonSchemaObject;
    return derefSchema(target, root, nextSeen);
  }
  const properties = schema.properties
    ? Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, derefSchema(v, root, seen) ?? {}]))
    : undefined;
  const items = schema.items ? derefSchema(schema.items, root, seen) : undefined;
  const additionalProperties =
    schema.additionalProperties && typeof schema.additionalProperties === "object"
      ? derefSchema(schema.additionalProperties, root, seen)
      : schema.additionalProperties;

  return {
    ...schema,
    ...(properties !== undefined ? { properties } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {}),
  };
}

function defaultOperationId(method: HttpMethod, path: string): string {
  const cleaned = path
    .replace(/\{([^}]+)\}/g, "By_$1")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part, i) => (i === 0 ? part.toLowerCase() : `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`))
    .join("");
  return `${method}${cleaned ? `${cleaned.slice(0, 1).toUpperCase()}${cleaned.slice(1)}` : "Root"}`;
}

function pickJsonSchema(content: unknown, root: Record<string, unknown>): JsonSchemaObject | undefined {
  if (!content || typeof content !== "object") return undefined;
  const map = content as Record<string, unknown>;
  const media = (map["application/json"] ?? Object.values(map)[0]) as { schema?: JsonSchemaObject } | undefined;
  return derefSchema(media?.schema, root);
}

/** Parses an OpenAPI 3.x document object into resolved operations and component schemas. */
export function parseOpenApiSpec(raw: unknown): ParsedOpenApiSpec {
  if (!raw || typeof raw !== "object") {
    throw new Error("OpenAPI spec must be a JSON object");
  }
  const doc = raw as Record<string, unknown>;
  const openapiVersion = typeof doc["openapi"] === "string" ? doc["openapi"] : "";
  if (!openapiVersion.startsWith("3.")) {
    throw new Error(`Expected OpenAPI 3.x spec, got "${openapiVersion || "missing openapi field"}"`);
  }

  const info = (doc["info"] ?? {}) as Record<string, unknown>;
  const title = typeof info["title"] === "string" ? info["title"] : "API";
  const version = typeof info["version"] === "string" ? info["version"] : "0.0.0";
  const servers = Array.isArray(doc["servers"]) ? (doc["servers"] as Array<{ url?: string }>) : [];
  const serverUrl = typeof servers[0]?.url === "string" ? servers[0].url : undefined;

  const components = (doc["components"] ?? {}) as Record<string, unknown>;
  const rawSchemas = (components["schemas"] ?? {}) as Record<string, JsonSchemaObject>;
  const schemas: Record<string, JsonSchemaObject> = {};
  for (const [name, schema] of Object.entries(rawSchemas)) {
    schemas[name] = derefSchema(schema, doc) ?? {};
  }

  const paths = (doc["paths"] ?? {}) as Record<string, Record<string, unknown>>;
  const operations: OpenApiOperation[] = [];
  const usedIds = new Set<string>();

  for (const [path, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const sharedParams = Array.isArray(pathItem["parameters"]) ? (pathItem["parameters"] as unknown[]) : [];

    for (const method of HTTP_METHODS) {
      const opRaw = pathItem[method];
      if (!opRaw || typeof opRaw !== "object") continue;
      const op = opRaw as Record<string, unknown>;

      const rawId =
        typeof op["operationId"] === "string" && op["operationId"].trim().length > 0
          ? op["operationId"].trim()
          : defaultOperationId(method, path);
      const operationId = usedIds.has(rawId) ? `${rawId}_${operations.length + 1}` : rawId;
      usedIds.add(operationId);

      const opParams = Array.isArray(op["parameters"]) ? (op["parameters"] as unknown[]) : [];
      const mergedParams = new Map<string, OpenApiParameter>();
      for (const p of [...sharedParams, ...opParams]) {
        const resolved =
          p && typeof p === "object" && typeof (p as { $ref?: unknown }).$ref === "string"
            ? (resolvePointer(doc, (p as { $ref: string }).$ref) as Record<string, unknown>)
            : (p as Record<string, unknown>);
        if (!resolved || typeof resolved["name"] !== "string" || typeof resolved["in"] !== "string") continue;
        const paramIn = resolved["in"] as OpenApiParameter["in"];
        const schema = derefSchema(resolved["schema"] as JsonSchemaObject | undefined, doc);
        mergedParams.set(`${paramIn}:${resolved["name"]}`, {
          name: resolved["name"],
          in: paramIn,
          required: paramIn === "path" ? true : Boolean(resolved["required"]),
          ...(typeof resolved["description"] === "string" ? { description: resolved["description"] } : {}),
          ...(schema !== undefined ? { schema } : {}),
        });
      }

      let reqBodyRaw = op["requestBody"] as Record<string, unknown> | undefined;
      if (reqBodyRaw && typeof reqBodyRaw["$ref"] === "string") {
        reqBodyRaw = resolvePointer(doc, reqBodyRaw["$ref"]) as Record<string, unknown>;
      }
      const requestBodySchema = reqBodyRaw ? pickJsonSchema(reqBodyRaw["content"], doc) : undefined;
      const requestBodyRequired = Boolean(reqBodyRaw?.["required"]);

      const responses = (op["responses"] ?? {}) as Record<string, Record<string, unknown>>;
      const okKey = Object.keys(responses)
        .filter((k) => /^2\d\d$/.test(k))
        .sort()[0];
      let okResp = okKey ? responses[okKey] : undefined;
      if (okResp && typeof okResp["$ref"] === "string") {
        okResp = resolvePointer(doc, okResp["$ref"]) as Record<string, unknown>;
      }
      const responseSchema = okResp ? pickJsonSchema(okResp["content"], doc) : undefined;

      operations.push({
        operationId,
        method,
        path,
        ...(typeof op["summary"] === "string" ? { summary: op["summary"] } : {}),
        ...(typeof op["description"] === "string" ? { description: op["description"] } : {}),
        parameters: [...mergedParams.values()],
        ...(requestBodySchema !== undefined ? { requestBodySchema } : {}),
        requestBodyRequired,
        ...(responseSchema !== undefined ? { responseSchema } : {}),
      });
    }
  }

  return {
    title,
    version,
    ...(serverUrl !== undefined ? { serverUrl } : {}),
    operations,
    schemas,
  };
}

/** Converts a namespace and OpenAPI `operationId` into a valid lowercase Taskwright activity id (e.g. `billing.create-invoice`). */
export function toActivityId(namespace: string, operationId: string): string {
  const kebab = (value: string) =>
    value
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase();
  const ns = kebab(namespace) || "api";
  const op = kebab(operationId) || "call";
  return `${ns}.${op}`;
}

/** Reads and parses an OpenAPI 3.x JSON file from disk. */
export function loadOpenApiSpec(specPath: string): ParsedOpenApiSpec {
  const raw = JSON.parse(readFileSync(specPath, "utf8")) as unknown;
  return parseOpenApiSpec(raw);
}

/** Compiles a resolved OpenAPI JSON Schema object into a Zod validator. */
export function jsonSchemaToZod(schema?: JsonSchemaObject): z.ZodType {
  if (!schema) return z.unknown();

  let base: z.ZodType;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const vals = schema.enum;
    if (vals.every((v): v is string => typeof v === "string")) {
      base = z.enum(vals as [string, ...string[]]);
    } else {
      base = z.unknown().refine((v) => vals.includes(v), { message: "Value not in OpenAPI enum" });
    }
  } else {
    const typeList = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    const primary = typeList.find((t) => t !== "null");
    switch (primary) {
      case "string":
        base = z.string();
        break;
      case "integer":
        base = z.number().int();
        break;
      case "number":
        base = z.number();
        break;
      case "boolean":
        base = z.boolean();
        break;
      case "array":
        base = z.array(jsonSchemaToZod(schema.items));
        break;
      case "object": {
        const requiredSet = new Set(schema.required ?? []);
        const shape: Record<string, z.ZodType> = {};
        for (const [key, propSchema] of Object.entries(schema.properties ?? {})) {
          const field = jsonSchemaToZod(propSchema);
          shape[key] = requiredSet.has(key) ? field : field.optional();
        }
        base = Object.keys(shape).length > 0 ? z.object(shape).passthrough() : z.record(z.string(), z.unknown());
        break;
      }
      default:
        base = z.unknown();
        break;
    }
    if (typeList.includes("null")) {
      base = base.nullable();
    }
  }

  return schema.nullable ? base.nullable() : base;
}
