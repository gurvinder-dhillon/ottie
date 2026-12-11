// SPDX-License-Identifier: Apache-2.0
// Ottie Windows desktop fixture (PH1-T05): a WinForms window with the same controls as the macOS fixture.
// UI Automation exposes each control's Name as its AutomationId, so `id=` locators reach it. The secret field never
// shows its value. The app quits by itself after OTTIE_FIXTURE_TTL_SECONDS (default 300).
using System;
using System.Drawing;
using System.Windows.Forms;

static class OttieFixture
{
    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.Run(new FixtureForm());
    }
}

class FixtureForm : Form
{
    readonly TextBox invoice, amount, secret;
    readonly CheckBox approve;
    readonly Label status;
    readonly Panel form, secondary;

    public FixtureForm()
    {
        Text = "Ottie Windows Fixture";
        ClientSize = new Size(460, 360);
        FormBorderStyle = FormBorderStyle.FixedSingle;

        form = new Panel { Name = "form", Bounds = new Rectangle(0, 0, 460, 300) };
        invoice = Field(0, "Invoice Number", "invoice-number");
        amount = Field(1, "Amount", "invoice-amount");
        secret = Field(2, "API Secret", "api-secret");
        secret.UseSystemPasswordChar = true;

        approve = new CheckBox { Name = "auto-approve", Text = "Auto Approve", Bounds = new Rectangle(170, 136, 200, 24) };
        form.Controls.Add(approve);

        var submit = new Button { Name = "submit-invoice", Text = "Submit Invoice", Bounds = new Rectangle(170, 176, 140, 32) };
        submit.Click += (s, e) => OnSubmit();
        var reset = new Button { Name = "reset-form", Text = "Reset", Bounds = new Rectangle(320, 176, 110, 32) };
        reset.Click += (s, e) => OnReset();
        form.Controls.Add(submit);
        form.Controls.Add(reset);

        status = new Label { Name = "submission-status", Text = "Ready", Bounds = new Rectangle(24, 230, 410, 24) };
        // No AccessibleName: UI Automation then names the label by its text, so the status reads "Ready", "Submitted: …".
        form.Controls.Add(status);

        // Switch View takes the form out of the window (and the UI Automation tree), so a ref taken before goes stale.
        secondary = new Panel { Name = "secondary", Bounds = new Rectangle(0, 0, 460, 300) };
        secondary.Controls.Add(new Label { Name = "secondary-status", Text = "Secondary View Active", Bounds = new Rectangle(24, 120, 410, 28) });

        var switchView = new Button { Name = "switch-view", Text = "Switch View", Bounds = new Rectangle(24, 312, 140, 32) };
        switchView.Click += (s, e) => OnSwitch();

        Controls.Add(form);
        Controls.Add(switchView);

        int ttl;
        if (!int.TryParse(Environment.GetEnvironmentVariable("OTTIE_FIXTURE_TTL_SECONDS"), out ttl)) ttl = 300;
        var timer = new Timer { Interval = ttl * 1000 };
        timer.Tick += (s, e) => Close();
        timer.Start();
    }

    TextBox Field(int row, string label, string id)
    {
        int y = 16 + row * 40;
        form.Controls.Add(new Label { Text = label, Bounds = new Rectangle(24, y + 4, 140, 22) });
        var box = new TextBox { Name = id, AccessibleName = label, Bounds = new Rectangle(170, y, 260, 26) };
        form.Controls.Add(box);
        return box;
    }

    void OnSubmit()
    {
        string approved = approve.Checked ? "approved" : "pending";
        string hasSecret = secret.Text.Length > 0 ? "secret-set" : "no-secret"; // never echo the secret itself
        status.Text = "Submitted: " + invoice.Text.Trim() + " (" + amount.Text.Trim() + ", " + approved + ", " + hasSecret + ")";
    }

    void OnReset()
    {
        invoice.Text = amount.Text = secret.Text = "";
        approve.Checked = false;
        status.Text = "Ready";
    }

    void OnSwitch()
    {
        if (form.Parent != null) { Controls.Remove(form); Controls.Add(secondary); }
        else { Controls.Remove(secondary); Controls.Add(form); }
    }
}
