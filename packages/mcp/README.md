# @taskwright/mcp

Helpers for Taskwright's authoring MCP server, which coding agents use to write automations. At present it provides compact snapshots: `formatCompactSnapshot` turns a driver's `UiNode` tree into a short, token-efficient text with short refs, and `resolveShortRef` maps a short ref back to the node. The MCP server itself arrives with PH0-T14.

Licence: Apache-2.0.
