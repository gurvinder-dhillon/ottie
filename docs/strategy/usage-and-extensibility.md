---
title: "Usage & Extensibility"
---

<Badge type="info" text="Tier 1 · Evergreen Strategy" /> <Badge type="info" text="Audience: RPA Devs, QA, Software Engineers, Enterprises" /> <Badge type="tip" text="Cadence: Rarely Updated" />

# Usage & Extensibility Playbook

How developers, QA teams, RPA engineers, AI coding agents, startups, and enterprises use Taskwright day-to-day—and how anyone can extend it for proprietary apps without waiting on the core team.

## 1. Real-World Hybrid Workflow (One Script, All Surfaces)

In Taskwright, one workflow can cross web, native desktop, legacy Java, screenshots and human approvals with shared state, secrets, durability and one trace timeline. This is the **target state**; the comments show the phase in which each part arrives (see [Roadmap](../sdlc/roadmap.md)).

```
import { workflow, z } from "@taskwright/sdk";

const InvoiceSchema = z.object({
  vendor: z.string(),
  invoiceNo: z.string(),
  amount: z.number(),
});

export const reconcileVendorInvoice = workflow({
  id: "finance.reconcile-invoice",
  queue: "ap-invoices",                              // queues: Phase 3
  async run(ctx, item: { portalUrl: string }) {
    // 1. Web (Playwright plugin, no model calls) — Phase 0
    const pdfPath = await ctx.step("download-invoice", async () => {
      const page = await ctx.web.open(item.portalUrl, { sessionProfile: "vendor-prod" });
      await page.locator("#pin").fill(ctx.secrets.ref("VENDOR_PORTAL_PIN")); // value injected by the driver
      return page.getByRole("link", { name: "Download Latest PDF" }).download();
    });

    // 2. Typed AI extraction with confidence — Phase 1
    const { data: invoice, confidence } = await ctx.step("parse-pdf", () =>
      ctx.ai.extract(pdfPath, InvoiceSchema)
    );

    // 3. Durable human approval, no compute held while waiting — Phase 3
    if (confidence < 0.92 || invoice.amount > 10_000) {
      const decision = await ctx.human.approve({
        title: `Approve #${invoice.invoiceNo} ($${invoice.amount})`,
        schema: InvoiceSchema,
        initialData: invoice,
      });
      if (!decision.approved) return { status: "rejected" };
    }

    // 4. Desktop ERP (agent-desktop plugin) — macOS in Phase 0, Windows in Phase 1
    const erp = await ctx.desktop.attach({ app: "AcmeERP" });
    await ctx.step("enter-invoice", async () => {
      await erp.locator("role=textbox[name='Vendor']").fill(invoice.vendor);
      await erp.locator("role=textbox[name='Amount']").fill(String(invoice.amount));
    });
    await ctx.step("post-invoice", async () => {           // state-changing: safe to resume (ADR-004)
      await erp.locator("role=button[name='Post']").click();
    }, {
      check: () => erp.locator(`role=row[name*='${invoice.invoiceNo}'] >> text=Posted`).isVisible(),
      postCondition: () => erp.locator("text=Document posted").isVisible(),
    });

    // 5. Legacy Java Swing app (Java Access Bridge plugin) — Phase 2
    await ctx.step("authorize-payment", async () => {
      const bank = await ctx.desktop.attach({ title: "Treasury Client" });
      await bank.locator("role=button[name='Authorize']").click();
    }, { retry: "never" });                               // never auto-retry a payment

    return { status: "reconciled", invoiceNo: invoice.invoiceNo };
  },
});
```

## 2. User Journeys by Audience

### A. AI Coding Agent + Developer

1. Developer runs `npx taskwright init` and enables the built-in **Taskwright MCP Server** in Claude Code, Cursor, Codex or another MCP-capable agent.
2. Developer tells the agent: *"Log into our staging portal, export the monthly CSV, open it in LibreOffice/Excel, and upload the summary."*
3. The agent uses Taskwright's **MCP tools** (`snapshot`, `try_step`, `run`) to explore both the browser and the desktop app, verifies each step, and writes typed TypeScript or Python code plus the flow's lockfile into Git.
4. The workflow runs deterministically with no model calls. If a button moves next month, Taskwright heals it, checks the post-condition, and proposes the fix as a pull request.

### B. QA & Test Automation Teams

- Use Taskwright directly inside Vitest, Jest, Playwright Test, or Pytest to validate **cross-boundary E2E journeys** (e.g., Web onboarding → native macOS/Windows desktop installer → Electron app sync).
- Inspect failures using the **Time-Travel Trace Viewer** (synchronized code line, DOM/Accessibility tree diff, screenshots, and network HAR).

### C. Enterprise RPA & Ops Teams

- Deploy Taskwright Control Plane via Docker/Kubernetes with **Work Queues**, **Cron/Event Triggers**, **CyberArk/HashiCorp Vault**, and **Slack/Teams HITL approvals**.
- When an unattended bot hits unexpected 2FA or a CAPTCHA, an operator clicks **Take Control** in the Web Action Center (live WebRTC/noVNC takeover), resolves the prompt, and hands control back to the bot. Taskwright does not try to bypass CAPTCHAs.

### D. Platform Teams Already Running Temporal, Airflow, or Google ADK

- **Temporal users:** Add `@taskwright/executor-temporal` in `taskwright.config.ts`—every `ctx.step()` runs as a Temporal Activity, and the executor passes the same ADR-004 contract suite as the built-in journal.
- **Airflow / Dagster / Kestra users:** Invoke Taskwright flows from existing DAGs via the thin `TaskwrightOperator`, Python SDK, or CLI.
- **Google ADK / LangGraph users:** Mount Taskwright's MCP server via `McpToolset` to give existing AI agents reliable web and desktop hands.

## 3. How Users Extend Taskwright

Users never wait on core maintainers to support a proprietary enterprise app, custom guardrail, or internal tool. Taskwright has **one plugin contract** (ADR-003), used three ways:

### 1. Single-File Plugins

Drop a `.ts` file into `.taskwright/plugins/` for approval gates, domain allow-lists, masking rules or custom telemetry hooks.

### 2. Driver Plugins in Any Language

Write a small **Python or TypeScript** driver that runs over stdio (for example SAP GUI Scripting via `win32com`, mainframe 3270, an in-house ERP) and register it, pinned, in `taskwright.config.ts`.

### 3. Reusable Domain Packs

Publish versioned npm/PyPI packs (e.g., `@acme/taskwright-sap`) bundling reusable sub-flows, their lockfiles and tests, and MCP tool descriptions.

### Example: A Security Guard in One File

```
// .taskwright/plugins/wire-transfer-guard.ts
import { definePlugin } from "@taskwright/sdk";

export default definePlugin({
  id: "wire-transfer-guard",
  provides: {
    hooks: {
      async beforeAction(ctx, action) {
        if (/wire transfer|delete account/i.test(action.targetName ?? "")) {
          await ctx.human.confirm(`Allow sensitive action: "${action.targetName}"?`); // throws if refused
        }
      },
    },
  },
});
```

### Example: A Python SAP GUI Driver (no core changes)

```
# plugins/sap_gui.py — runs out-of-process, speaks the same contract over stdio
import win32com.client
from taskwright_plugin import Driver, define_plugin

class SapGui(Driver):
    def can_handle(self, target):
        return 100 if target.window_class == "SAP_FRONTEND_SESSION" else 0

    def snapshot(self, target_id, opts):
        session = win32com.client.GetObject("SAPGUI").GetScriptingEngine.Children(0).Children(0)
        return serialize_sap_tree(session.ActiveWindow)

    def perform(self, target_id, ref, action):
        el = resolve_sap_control(ref)
        if action["type"] == "click": el.press()
        elif action["type"] == "fill": el.text = action["value"]

define_plugin(id="sap-gui", provides={"driver": SapGui()}).serve()
```

Both examples run against the Provider TCK in CI before they are published as reference plugins.
