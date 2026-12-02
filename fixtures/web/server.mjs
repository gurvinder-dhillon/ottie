import { createServer } from "node:http";

/**
 * Local zero-dependency web fixture server used by Playwright provider tests
 * (PH0-T07), authoring MCP tests (PH0-T14), and the Phase 0 exit test (PH0-T18).
 */
export async function startWebFixtureServer() {
  const submissions = [];

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Taskwright Web Fixture</title>
</head>
<body>
  <main>
    <h1>Invoice Portal</h1>
    <form id="invoice-form" method="POST" action="/submit">
      <label for="invoice-number">Invoice Number</label>
      <input id="invoice-number" name="invoiceNumber" data-testid="invoice-number" type="text" />

      <label for="invoice-amount">Amount</label>
      <input id="invoice-amount" name="amount" data-testid="invoice-amount" type="text" />

      <label for="api-secret">API Secret</label>
      <input id="api-secret" name="apiSecret" data-testid="api-secret" type="password" />

      <label for="department">Department</label>
      <select id="department" name="department" data-testid="department">
        <option value="finance">Finance</option>
        <option value="operations">Operations</option>
        <option value="engineering">Engineering</option>
      </select>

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
</html>`);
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
  <title>Reports — Taskwright Web Fixture</title>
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
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
