import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { definePlugin, defineService } from "@taskwright/protocol";
import type { ActionRequest, SnapshotResult } from "@taskwright/protocol";
import { REDACTED_MARKER, SecretMasker, TaskwrightKernel } from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taskwright-secrets-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@taskwright/core secret references, masking & artifact scan (PH0-T10)", () => {
  it("resolves ctx.secrets.ref(name) inside the driver at typing time and masks logs, events, snapshots and errors", async () => {
    const SECRET_A = "tw-secret-alpha-847291";
    const SECRET_B = "tw-secret-alpha-847291-extended"; // tests longest-first overlap masking

    const envMap: Record<string, string> = {
      ERP_PASSWORD: SECRET_A,
      ERP_TOKEN: SECRET_B,
    };

    const kernel = new TaskwrightKernel();
    await kernel.registerPlugin(
      definePlugin({
        id: "test-env-secrets",
        version: "0.1.0",
        provides: {
          services: [
            defineService("secrets", "1.0.0", {
              resolve: async (name: string) => {
                const v = envMap[name];
                if (!v) throw new Error(`Missing secret "${name}"`);
                return v;
              },
            }),
          ],
        },
      }),
    );

    // 1. Flow only creates opaque SecretRef handles (never sees raw values).
    const passRef = kernel.secrets.ref("ERP_PASSWORD");
    const tokenRef = kernel.secrets.ref("ERP_TOKEN");
    expect(passRef).toEqual({ $secret: "ERP_PASSWORD" });
    expect(JSON.stringify(passRef)).not.toContain(SECRET_A);
    expect(() => kernel.secrets.ref("")).toThrow();

    // 2. Driver resolves at the moment of typing via kernel.createDriverSecretResolver().
    const resolver = kernel.createDriverSecretResolver();
    const typedValues: string[] = [];

    const simulateDriverPerform = async (action: ActionRequest): Promise<void> => {
      if (action.kind === "fill" && typeof action.value === "object" && "$secret" in action.value) {
        const raw = await resolver.resolve(action.value.$secret);
        typedValues.push(raw);
      }
    };

    await simulateDriverPerform({ kind: "fill", value: passRef });
    await simulateDriverPerform({ kind: "fill", value: tokenRef });
    expect(typedValues).toEqual([SECRET_A, SECRET_B]);

    // 3. Masking across logs, events, snapshots, and error messages.
    const maskedLog = kernel.masker.maskString(`Typed token=${SECRET_B} and pass=${SECRET_A}`);
    expect(maskedLog).toBe(`Typed token=${REDACTED_MARKER} and pass=${REDACTED_MARKER}`);
    expect(maskedLog).not.toContain(SECRET_A);
    expect(maskedLog).not.toContain(SECRET_B);

    const rawEvent = {
      type: "action.fill",
      targetId: "web-1",
      detail: `filled ${SECRET_A}`,
      nested: [{ token: SECRET_B }],
    };
    const maskedEvent = kernel.masker.maskValue(rawEvent);
    expect(JSON.stringify(maskedEvent)).not.toContain(SECRET_A);
    expect(JSON.stringify(maskedEvent)).not.toContain(SECRET_B);

    const rawSnapshot: SnapshotResult = {
      snapshotId: "snap-1",
      root: {
        ref: "@s:0",
        role: "window",
        name: `Portal (${SECRET_A})`,
        states: { enabled: true, visible: true, focused: true },
        hasChildren: true,
        children: [
          {
            ref: "@s:1",
            role: "textbox",
            name: "Password",
            value: SECRET_A,
            states: { enabled: true, visible: true, focused: true },
            hasChildren: false,
          },
        ],
      },
    };
    const maskedSnapshot = kernel.masker.maskValue(rawSnapshot);
    expect(JSON.stringify(maskedSnapshot)).not.toContain(SECRET_A);

    const rawErr = new Error(`Driver failed while typing ${SECRET_B} into input`);
    const maskedErr = kernel.masker.maskError(rawErr);
    expect(maskedErr.message).toBe(`Driver failed while typing ${REDACTED_MARKER} into input`);
    expect(maskedErr.message).not.toContain(SECRET_B);
    expect(maskedErr.stack ?? "").not.toContain(SECRET_B);

    await kernel.dispose();
  });

  it("artifact scan passes on clean masked artifacts and fails immediately if any secret value leaks", () => {
    const SECRET = "tw-injected-secret-99887766";
    const masker = new SecretMasker();
    masker.register(SECRET);

    const dir = makeTempDir();
    writeFileSync(join(dir, "run.log"), masker.maskString(`step=login password=${SECRET}\n`), "utf8");
    writeFileSync(
      join(dir, "events.json"),
      JSON.stringify(masker.maskValue({ events: [{ msg: `sent ${SECRET}` }] })),
      "utf8",
    );
    writeFileSync(join(dir, "snapshot.json"), JSON.stringify(masker.maskValue({ value: SECRET })), "utf8");

    // Clean artifacts pass.
    expect(() => masker.assertDirectoryClean(dir)).not.toThrow();

    // Deliberately leak the secret into a file — scan MUST fail and name the file without printing the secret.
    const leakedFile = join(dir, "leaked-trace.json");
    writeFileSync(leakedFile, JSON.stringify({ raw: SECRET }), "utf8");

    let caught: Error | undefined;
    try {
      masker.assertDirectoryClean(dir);
    } catch (err) {
      caught = err instanceof Error ? err : new Error(String(err));
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toContain("leaked-trace.json");
    expect(caught?.message).not.toContain(SECRET);
  });
});
