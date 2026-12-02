import { describe, expect, it } from "vitest";
import plugin, { SecretNotFoundError, createEnvSecretStore, createEnvSecretsPlugin } from "./index.js";

describe("@taskwright/secrets-env (PH0-T10)", () => {
  it("exports a valid definePlugin manifest with secrets and ADR-006 secrets service", () => {
    expect(plugin.manifest.id).toBe("secrets-env");
    expect(plugin.manifest.provides.secrets).toBe(true);
    expect(plugin.manifest.provides.services?.[0]?.name).toBe("secrets");
  });

  it("resolves secrets from the environment and supports an optional prefix", async () => {
    const store = createEnvSecretStore({
      env: {
        TW_DB_PASS: "s3cr3t-value",
        OTHER_KEY: "should-not-leak",
      },
      prefix: "TW_",
    });

    expect(await store.resolve("DB_PASS")).toBe("s3cr3t-value");

    await expect(store.resolve("MISSING")).rejects.toBeInstanceOf(SecretNotFoundError);
    try {
      await store.resolve("MISSING");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain("s3cr3t-value");
      expect(message).not.toContain("should-not-leak");
    }
  });

  it("rejects empty secret values", async () => {
    const p = createEnvSecretsPlugin({ env: { EMPTY_SECRET: "" } });
    await expect(p.provides.secrets?.resolve("EMPTY_SECRET")).rejects.toThrow(SecretNotFoundError);
  });
});
