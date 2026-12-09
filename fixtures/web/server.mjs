import { createServer } from "node:http";

/**
 * Local zero-dependency web fixture server used by Playwright provider tests
 * (PH0-T07), authoring MCP tests (PH0-T14), and the Phase 0 exit test (PH0-T18).
 */
export async function startWebFixtureServer() {
  const submissions = [];
  // The variant served when the URL names none: the page changes in place, as a real site does (#222).
  let currentVariant = "";

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(invoicePage(url.searchParams.get("variant") ?? currentVariant));
      return;
    }

    if (req.method === "POST" && url.pathname === "/submit") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const params = new URLSearchParams(body);
        const record = {
          id: submissions.length + 1,
          invoiceNumber: params.get("invoiceNumber") ?? "",
          amount: params.get("amount") ?? "",
          apiSecret: params.get("apiSecret") ?? "",
          department: params.get("department") ?? "",
          autoApprove: params.get("autoApprove") === "yes",
        };
        submissions.push(record);

        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Invoice Submitted</title>
</head>
<body>
  <main>
    <h1>Invoice Submitted</h1>
    <p data-testid="submission-status">Recorded #${record.id}: ${record.invoiceNumber} (${record.department})</p>
    <a href="/">Back to Portal</a>
  </main>
</body>
</html>`);
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/reports") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Reports — Ottie Web Fixture</title>
</head>
<body>
  <main>
    <h1>Report Summary</h1>
    <p data-testid="report-count">Total submissions: ${submissions.length}</p>
    <a href="/">Back to Portal</a>
  </main>
</body>
</html>`);
      return;
    }

    if (req.method === "GET" && url.pathname === "/download/invoices.csv") {
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="invoices.csv"',
      });
      res.end("invoice_number,amount,status\nINV-1001,250.00,approved\n");
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/submissions") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ count: submissions.length, submissions }));
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    submissions,
    /** Serves `variant` (see invoicePage) at `/` from now on; `""` restores the original page. */
    setVariant: (variant) => {
      currentVariant = variant;
    },
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

/**
 * The invoice form. `?variant=` serves UI mutations for healing tests (PH1-T03), each breaking one kind of selector:
 *   renamed-id   the invoice number field's id and test id change (label unchanged)
 *   relabelled   the amount field's label changes (id unchanged)
 *   moved        the invoice number field moves to the end of the form and its id changes (label unchanged)
 *   ambiguous    the invoice number id changes and a second field gets the same label (must NOT be healed)
 *   redesigned   the invoice number field is wrapped in a layout div, its id changes and its label is reworded
 *                ("Invoice No."): every rung 1 clue breaks; rung 2 (structural diff, PH1-T04) still finds it
 *   removed      the invoice number field is gone (must NOT be healed onto another field)
 */
function invoicePage(variant) {
  const invoiceId = ["renamed-id", "moved", "ambiguous"].includes(variant)
    ? "invoice-no"
    : variant === "redesigned"
      ? "inv-ref"
      : "invoice-number";
  const amountLabel = variant === "relabelled" ? "Total amount" : "Amount";
  const invoiceInput = `<input id="${invoiceId}" name="invoiceNumber" data-testid="${invoiceId}" type="text" />`;
  const invoiceField =
    variant === "removed"
      ? ""
      : variant === "redesigned"
        ? `
      <label for="${invoiceId}">Invoice No.</label>
      <div class="field">${invoiceInput}</div>
`
        : `
      <label for="${invoiceId}">Invoice Number</label>
      ${invoiceInput}
`;
  const twin =
    variant === "ambiguous"
      ? `
      <label for="invoice-copy">Invoice Number</label>
      <input id="invoice-copy" name="invoiceCopy" data-testid="invoice-copy" type="text" />
`
      : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Ottie Web Fixture</title>
</head>
<body>
  <main>
    <h1>Invoice Portal</h1>
    <form id="invoice-form" method="POST" action="/submit">${variant === "moved" ? "" : invoiceField}${twin}
      <label for="invoice-amount">${amountLabel}</label>
      <input id="invoice-amount" name="amount" data-testid="invoice-amount" type="text" />

      <label for="api-secret">API Secret</label>
      <input id="api-secret" name="apiSecret" data-testid="api-secret" type="password" />

      <label for="department">Department</label>
      <select id="department" name="department" data-testid="department">
        <option value="finance">Finance</option>
        <option value="operations">Operations</option>
        <option value="engineering">Engineering</option>
      </select>
${variant === "moved" ? `      <fieldset><legend>Reference</legend>${invoiceField}      </fieldset>\n` : ""}
      <label>
        <input id="auto-approve" name="autoApprove" data-testid="auto-approve" type="checkbox" value="yes" />
        Auto-approve
      </label>

      <button type="submit" data-testid="submit-invoice">Submit Invoice</button>
    </form>

    <nav aria-label="Portal Navigation">
      <a href="/reports" data-testid="nav-reports">Go to Reports</a>
      <a href="/download/invoices.csv" download="invoices.csv" data-testid="download-csv">Download CSV</a>
    </nav>
  </main>
</body>
</html>`;
}
