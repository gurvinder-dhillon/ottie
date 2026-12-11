# Ottie Linux desktop fixture

A GTK 3 window (`invoice_fixture.py`, Python and PyGObject) with the same controls as the [macOS fixture](../macos-app/README.md). `@ottie-ai/provider-agent-desktop` runs its provider TCK and integration checks against it on Linux (PH1-T06).

- Every control sets an AT-SPI accessible id (`invoice-number`, `invoice-amount`, `api-secret`, `auto-approve`, `submit-invoice`, `reset-form`, `switch-view`, `submission-status`) and an accessible name, so `id=` and `role=…[name=…]` locators reach it.
- The secret field is a password entry, and the app never shows its value.
- "Switch View" takes the form out of the window, which makes old refs stale.
- The app quits by itself after `OTTIE_FIXTURE_TTL_SECONDS` (default 300).

CI (`plugins/provider-agent-desktop/scripts/linux-session.sh`) starts a `zenity` dialog first to hold the focus in its otherwise empty Xvfb desktop: agent-desktop will not launch an app while it cannot read the focused window. It is not a Python program, because agent-desktop names a Python script's app after its interpreter (`python3.x`), and `wait --text` is scoped by app name.

## Run

CI runs it in `.github/workflows/desktop-provider.yml`: Ubuntu 24.04, Xvfb, openbox, a D-Bus session and the AT-SPI bus, with `python3-gi` and `gir1.2-gtk-3.0` from apt. On a Linux desktop with those packages:

```bash
pnpm --filter @ottie-ai/provider-agent-desktop build
OTTIE_DESKTOP_INTEGRATION=1 pnpm --filter @ottie-ai/provider-agent-desktop test:desktop
```
