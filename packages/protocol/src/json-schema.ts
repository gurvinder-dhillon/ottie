import { z } from "zod";
import { ActionRequestSchema, ActionResultSchema } from "./actions.js";
import { RunEventSchema, RunEventSummarySchema } from "./events.js";
import {
  DriverCapabilitiesSchema,
  DriverProviderDescriptorSchema,
  SnapshotOptionsSchema,
  SnapshotResultSchema,
} from "./driver.js";
import { PluginConfigEntrySchema, PluginManifestSchema } from "./plugin.js";
import {
  JournalRunBeginResultSchema,
  JournalStepDecisionSchema,
  JsonRpcMessageSchema,
  ProtocolRpcRequestSchema,
} from "./rpc.js";
import { RunIdentitySchema } from "./identity.js";
import { ActivityDescriptorSchema, ServiceDescriptorSchema } from "./services.js";
import { ParsedSelectorSchema, TargetDescriptorSchema, UiNodeSchema } from "./ui.js";
import { PROTOCOL_SCHEMA_BASE_URL, PROTOCOL_VERSION } from "./version.js";
import { JournalEventsResultSchema, KernelHelloResultSchema, KernelRpcRequestSchema } from "./kernel-rpc.js";

export const PROTOCOL_SCHEMAS = {
  "kernel-rpc-request": {
    title: "KernelRpcRequest",
    schema: KernelRpcRequestSchema,
  },
  "kernel-hello-result": {
    title: "KernelHelloResult",
    schema: KernelHelloResultSchema,
  },
  "journal-run-begin-result": {
    title: "JournalRunBeginResult",
    schema: JournalRunBeginResultSchema,
  },
  "journal-step-decision": {
    title: "JournalStepDecision",
    schema: JournalStepDecisionSchema,
  },
  "journal-events-result": {
    title: "JournalEventsResult",
    schema: JournalEventsResultSchema,
  },
  "ui-node": {
    title: "UiNode",
    schema: UiNodeSchema,
  },
  "service-descriptor": {
    title: "ServiceDescriptor",
    schema: ServiceDescriptorSchema,
  },
  "run-identity": {
    title: "RunIdentity",
    schema: RunIdentitySchema,
  },
  "activity-descriptor": {
    title: "ActivityDescriptor",
    schema: ActivityDescriptorSchema,
  },
  "target-descriptor": {
    title: "TargetDescriptor",
    schema: TargetDescriptorSchema,
  },
  "parsed-selector": {
    title: "ParsedSelector",
    schema: ParsedSelectorSchema,
  },
  "action-request": {
    title: "ActionRequest",
    schema: ActionRequestSchema,
  },
  "action-result": {
    title: "ActionResult",
    schema: ActionResultSchema,
  },
  "run-event": {
    title: "RunEvent",
    schema: RunEventSchema,
  },
  "run-event-summary": {
    title: "RunEventSummary",
    schema: RunEventSummarySchema,
  },
  "driver-capabilities": {
    title: "DriverCapabilities",
    schema: DriverCapabilitiesSchema,
  },
  "driver-provider": {
    title: "DriverProviderDescriptor",
    schema: DriverProviderDescriptorSchema,
  },
  "snapshot-options": {
    title: "SnapshotOptions",
    schema: SnapshotOptionsSchema,
  },
  "snapshot-result": {
    title: "SnapshotResult",
    schema: SnapshotResultSchema,
  },
  "plugin-manifest": {
    title: "PluginManifest",
    schema: PluginManifestSchema,
  },
  "plugin-config-entry": {
    title: "PluginConfigEntry",
    schema: PluginConfigEntrySchema,
  },
  "json-rpc-message": {
    title: "JsonRpcMessage",
    schema: JsonRpcMessageSchema,
  },
  "protocol-rpc-request": {
    title: "ProtocolRpcRequest",
    schema: ProtocolRpcRequestSchema,
  },
} as const;

export type ProtocolSchemaName = keyof typeof PROTOCOL_SCHEMAS;

export interface VersionedJsonSchema extends Record<string, unknown> {
  $schema: string;
  $id: string;
  title: string;
  "x-protocol-version": typeof PROTOCOL_VERSION;
}

export function buildJsonSchema(name: ProtocolSchemaName): VersionedJsonSchema {
  const entry = PROTOCOL_SCHEMAS[name];
  const generated = z.toJSONSchema(entry.schema, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `${PROTOCOL_SCHEMA_BASE_URL}/${name}.schema.json`,
    title: entry.title,
    "x-protocol-version": PROTOCOL_VERSION,
    ...generated,
  };
}

export function buildAllJsonSchemas(): Record<ProtocolSchemaName, VersionedJsonSchema> {
  const entries = (Object.keys(PROTOCOL_SCHEMAS) as ProtocolSchemaName[]).map(
    (name) => [name, buildJsonSchema(name)] as const,
  );
  return Object.fromEntries(entries) as Record<ProtocolSchemaName, VersionedJsonSchema>;
}
