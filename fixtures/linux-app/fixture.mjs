// SPDX-License-Identifier: Apache-2.0
// The Linux fixture (PH1-T06) is a Python GTK 3 script: nothing to build. It needs python3-gi and gir1.2-gtk-3.0.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** @returns {{ exePath: string, appName: string }} */
export function linuxFixtureApp() {
  return { exePath: join(here, "invoice_fixture.py"), appName: "invoice_fixture.py" };
}
