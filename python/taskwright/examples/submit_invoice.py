# SPDX-License-Identifier: Apache-2.0
"""Taskwright library mode from UiPath, or any tool that runs Python (PH1-T01 slice 3).

Two ways in, one result: a JSON string ``{"ok": true, "confirmation": ...}`` or ``{"ok": false, "error": ...}``.

- **Invoke Python Method:** load this file and call ``submit_invoice(portal, invoice, amount)``.
- **Invoke Process:** run ``python submit_invoice.py <portal-url> <invoice-number> <amount>``; it prints the JSON on
  one line and exits 0 on success, 1 on failure.

The secret comes from the PORTAL_API_SECRET environment variable. The driver types it; it never appears in the
output or in this process. Tested by python/taskwright/tests/test_library.py.
"""

from __future__ import annotations

import json
import sys

from taskwright import TaskwrightError, secrets, web


def submit_invoice(portal: str, invoice: str, amount: str) -> str:
    """Submits one invoice in the portal and returns the result as a JSON string."""
    try:
        with web.open(portal) as page:
            page.locator("id=invoice-number").fill(invoice)
            page.locator("id=invoice-amount").fill(amount)
            page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
            page.locator("role=button[name='Submit Invoice']").click()
            status = page.locator("id=submission-status")
            status.wait_for(has_text=invoice)
            return json.dumps({"ok": True, "confirmation": status.text_content()})
    except TaskwrightError as error:
        return json.dumps({"ok": False, "error": str(error)})


if __name__ == "__main__":
    portal_url, invoice_number, invoice_amount = sys.argv[1:4]
    result = submit_invoice(portal_url, invoice_number, invoice_amount)
    print(result)
    sys.exit(0 if json.loads(result)["ok"] else 1)
