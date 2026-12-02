import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTOCOL_SCHEMA_BASE_URL, PROTOCOL_VERSION, buildAllJsonSchemas } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../schemas");

mkdirSync(outDir, { recursive: true });

const schemas = buildAllJsonSchemas();
const names = Object.keys(schemas).sort();

for (const name of names) {
  const filePath = resolve(outDir, `${name}.schema.json`);
  const content = `${JSON.stringify(schemas[name], null, 2)}\n`;
  writeFileSync(filePath, content, "utf8");
}

const indexDoc = {
  protocolVersion: PROTOCOL_VERSION,
  baseUrl: PROTOCOL_SCHEMA_BASE_URL,
  schemas: names.map((name) => ({
    name,
    file: `${name}.schema.json`,
    id: schemas[name].$id,
    title: schemas[name].title,
  })),
};

writeFileSync(resolve(outDir, "index.json"), `${JSON.stringify(indexDoc, null, 2)}\n`, "utf8");

console.log(`Generated ${names.length} versioned JSON schemas (v${PROTOCOL_VERSION}) in ${outDir}`);
