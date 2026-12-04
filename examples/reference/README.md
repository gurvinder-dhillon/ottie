# Reference Automations (PH1-T19)

Ten realistic end-to-end reference automations in both **TypeScript** and **Python**, following the Phase 1 exit (`E1`) `automation.json` contract defined in [examples/phase1-exit/README.md](../phase1-exit/README.md).

| # | ID | Title | Targets |
| --- | --- | --- | --- |
| 1 | `invoice-entry` | Enter an invoice in the web portal with secret auth and post-condition | `web` |
| 2 | `report-download` | Export and parse a monthly finance report from a web portal | `web` |
| 3 | `employee-onboarding` | Multi-step employee onboarding with durable step replay | `web` |
| 4 | `expense-approval` | Submit an expense report and pause for manager approval on high amounts | `web` |
| 5 | `order-reconciliation` | Reconcile web portal orders against an Excel/CSV ledger | `web` |
| 6 | `customer-ticket-triage` | Triage and assign high-priority support tickets in a web queue | `web` |
| 7 | `vendor-compliance-check` | Verify vendor compliance records in a lookup portal | `web` |
| 8 | `inventory-restock-alert` | Detect low-stock SKUs in an inventory table and submit restock orders | `web` |
| 9 | `payroll-batch-submission` | Submit a payroll batch with idempotency keys and retry safety | `web` |
| 10 | `audit-log-archive` | Extract paginated audit logs across pages and verify record checksums | `web` |

## Running

```bash
# Validate all 10 automation.json manifests (fast, no browser)
pnpm --filter reference-automations test

# Run all 10 automations in both TypeScript and Python via the Phase 1 exit suite
pnpm --filter phase1-exit build && pnpm --filter phase1-exit test:exit
```
