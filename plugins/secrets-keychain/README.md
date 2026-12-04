# @taskwright/secrets-keychain

Read-only OS keychain secret-store plugin for Taskwright (Threat Model T1). It provides both the ADR-003 `secrets` capability and the ADR-006 `"secrets"` service through the standard configured `createPlugin(context)` factory.

Store each secret as a generic-password item with service `taskwright` and account equal to its Taskwright secret reference. The service namespace can be changed with `options.service`. Resolution is lazy; the plugin never writes or logs secret values.

Install the package in the project and configure it in `taskwright.config.json`:

```json
{
  "plugins": [{ "package": "@taskwright/secrets-keychain", "options": { "service": "taskwright" } }]
}
```

Provision entries outside the plugin, for example using Keychain Access on
macOS or the interactive `secret-tool store --label=Taskwright service taskwright account PORTAL_PASSWORD`
on Linux. Do not pass secret values as arguments. Linux service and account
names cannot begin with `-` because they are passed to `secret-tool`.

## Platform adapters

- **macOS (experimental):** loads the exact-architecture `@napi-rs/keyring-darwin-arm64` or `@napi-rs/keyring-darwin-x64` native binding (both pinned to `2.1.2`) and calls `AsyncEntry.getPassword()`. The packages are MIT-licensed; their published third-party notices list permissively licensed dependencies. The general `@napi-rs/keyring` package is deliberately not used because it pulls platform binaries with different license terms.
- **Linux (experimental):** invokes `secret-tool lookup service <service> account <account>` and uses Secret Service (such as GNOME Keyring or KWallet), never keyutils. `secret-tool` and an available Secret Service are required. Its stdout is captured through a pipe; libsecret documents that it adds a display newline only for a terminal, so piped output is decoded verbatim.
- **Other platforms, including Windows:** rejected explicitly; no Windows implementation is claimed.

Linux commands are spawned without a shell. Only the service and reference are arguments; retrieved bytes travel through captured stdout, and stderr is discarded. Values are decoded as strict UTF-8 without trimming; empty values, invalid UTF-8, unavailable commands, nonzero exits, timeouts, and oversized output fail with fixed sanitized errors. The Linux output limit is 1 MiB and command timeout is 15 seconds.

## macOS integration-test limitation

The native adapter has no keychain-path selector and uses the OS keychain search behavior. A temporary-keychain integration cannot be safely isolated through this adapter; creating keychains with the `security` CLI can also affect the user's search list. No live integration tests were run on macOS or Linux. Unit tests inject the native-entry/command runners to verify command selection, exact secret strings (including Unicode and trailing newlines), and sanitized failure handling.
