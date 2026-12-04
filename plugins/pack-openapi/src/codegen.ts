// SPDX-License-Identifier: Apache-2.0
// TypeScript typed step wrapper generator from OpenAPI 3.x specs (PH1-T12, CAP-25).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadOpenApiSpec, parseOpenApiSpec, toActivityId } from "./spec.js";
import type { JsonSchemaObject, OpenApiOperation, OpenApiParameter, ParsedOpenApiSpec } from "./spec.js";

export interface OpenApiCodegenOptions {
  /** Activity namespace prefix, e.g. `"billing"`. */
  readonly namespace: string;
}

function pascalCase(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => `${p.slice(0, 1).toUpperCase()}${p.slice(1)}`)
    .join("");
}

function camelCase(name: string): string {
  const p = pascalCase(name);
  return p ? `${p.slice(0, 1).toLowerCase()}${p.slice(1)}` : "callApi";
}

function schemaToTsType(schema?: JsonSchemaObject): string {
  if (!schema) return "unknown";
  let ts: string;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    ts = schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  } else {
    const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    const primary = types.find((t) => t !== "null");
    switch (primary) {
      case "string":
        ts = "string";
        break;
      case "integer":
      case "number":
        ts = "number";
        break;
      case "boolean":
        ts = "boolean";
        break;
      case "array":
        ts = `Array<${schemaToTsType(schema.items)}>`;
        break;
      case "object": {
        const requiredSet = new Set(schema.required ?? []);
        const entries = Object.entries(schema.properties ?? {});
        if (entries.length === 0) {
          ts = "Record<string, unknown>";
        } else {
          const fields = entries.map(
            ([k, prop]) => `${JSON.stringify(k)}${requiredSet.has(k) ? "" : "?"}: ${schemaToTsType(prop)}`,
          );
          ts = `{ ${fields.join("; ")} }`;
        }
        break;
      }
      default:
        ts = "unknown";
        break;
    }
    if (types.includes("null")) {
      ts = `${ts} | null`;
    }
  }
  return schema.nullable ? `${ts} | null` : ts;
}

function paramsToTsType(params: readonly OpenApiParameter[]): string {
  const fields = params.map((p) => `${JSON.stringify(p.name)}${p.required ? "" : "?"}: ${schemaToTsType(p.schema)}`);
  return `{ ${fields.join("; ")} }`;
}

function emitOperation(op: OpenApiOperation, namespace: string): string {
  const typePrefix = pascalCase(op.operationId);
  const fnName = `${camelCase(op.operationId)}Step`;
  const pathParams = op.parameters.filter((p) => p.in === "path");
  const queryParams = op.parameters.filter((p) => p.in === "query");
  const headerParams = op.parameters.filter((p) => p.in === "header");

  const inputFields: string[] = ["  readonly baseUrl?: string;"];
  if (pathParams.length > 0) inputFields.push(`  readonly path: ${paramsToTsType(pathParams)};`);
  if (queryParams.length > 0) {
    const opt = queryParams.some((p) => p.required) ? "" : "?";
    inputFields.push(`  readonly query${opt}: ${paramsToTsType(queryParams)};`);
  }
  if (headerParams.length > 0) {
    const opt = headerParams.some((p) => p.required) ? "" : "?";
    inputFields.push(`  readonly headers${opt}: ${paramsToTsType(headerParams)};`);
  }
  if (op.requestBodySchema) {
    const opt = op.requestBodyRequired ? "" : "?";
    inputFields.push(`  readonly body${opt}: ${schemaToTsType(op.requestBodySchema)};`);
  }

  const responseType = op.responseSchema ? schemaToTsType(op.responseSchema) : "unknown";
  const isReadOnly = op.method === "get" || op.method === "head";
  const defaultStepOpts = isReadOnly ? "{ readOnly: true, ...stepOpts }" : "stepOpts";

  const activityId = toActivityId(namespace, op.operationId);

  return [
    `export interface ${typePrefix}Input {`,
    ...inputFields,
    `}`,
    ``,
    `export type ${typePrefix}Response = { readonly status: number; readonly data: ${responseType}; readonly headers: Readonly<Record<string, string>> };`,
    ``,
    `/** ${op.summary ?? `${op.method.toUpperCase()} ${op.path}`} */`,
    `export function ${fnName}(`,
    `  ctx: OpenApiStepContext,`,
    `  activities: OpenApiActivityRunner,`,
    `  input: ${typePrefix}Input,`,
    `  stepName = ${JSON.stringify(activityId)},`,
    `  stepOpts?: Record<string, unknown>,`,
    `): Promise<${typePrefix}Response> {`,
    `  return ctx.step(stepName, () => activities.run<${typePrefix}Response>(${JSON.stringify(activityId)}, input), ${defaultStepOpts});`,
    `}`,
  ].join("\n");
}

/** Generates a standalone TypeScript module of typed Taskwright step helpers for every OpenAPI operation. */
export function generateOpenApiStepsCode(
  spec: ParsedOpenApiSpec | Record<string, unknown>,
  options: OpenApiCodegenOptions,
): string {
  const parsed = Array.isArray((spec as ParsedOpenApiSpec).operations)
    ? (spec as ParsedOpenApiSpec)
    : parseOpenApiSpec(spec);

  const header = [
    `// Generated by @taskwright/pack-openapi from ${parsed.title} (${parsed.version}).`,
    `// Do not edit by hand; regenerate from the OpenAPI specification.`,
    ``,
    `export interface OpenApiStepContext {`,
    `  step<T>(name: string, fn: () => Promise<T>, opts?: Record<string, unknown>): Promise<T>;`,
    `}`,
    ``,
    `export interface OpenApiActivityRunner {`,
    `  run<T = unknown>(id: string, input: unknown): Promise<T>;`,
    `}`,
    ``,
  ].join("\n");

  const blocks = parsed.operations.map((op) => emitOperation(op, options.namespace));
  return `${header}\n${blocks.join("\n\n")}\n`;
}

/** Reads an OpenAPI JSON spec file and writes a generated TypeScript step module to `outPath`. */
export function generateOpenApiStepsFile(specPath: string, outPath: string, options: OpenApiCodegenOptions): string {
  const spec = loadOpenApiSpec(specPath);
  const code = generateOpenApiStepsCode(spec, options);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, code, "utf8");
  return outPath;
}
