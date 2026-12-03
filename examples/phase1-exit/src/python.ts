// SPDX-License-Identifier: Apache-2.0
// Whether the Python SDK (PH1-T01) exists in this checkout: the `taskwright` client package under python/.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./exit.js";

/** The Python SDK's package folder, once PH1-T01 adds it. */
export const PYTHON_SDK_DIR = join(REPO_ROOT, "python", "taskwright");

export function pythonSdkAvailable(): boolean {
  return existsSync(join(PYTHON_SDK_DIR, "pyproject.toml"));
}
