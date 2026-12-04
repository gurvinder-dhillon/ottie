import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const MACOS_FIXTURE_APP_NAME = "TaskwrightFixture";
export const MACOS_FIXTURE_BUNDLE_ID = "dev.taskwright.fixture.macos";

const SOURCE_PATH = join(here, "InvoiceFixture.swift");
const BUILD_DIR = join(here, ".build");
const APP_BUNDLE_PATH = join(BUILD_DIR, `${MACOS_FIXTURE_APP_NAME}.app`);
const CONTENTS_DIR = join(APP_BUNDLE_PATH, "Contents");
const MACOS_DIR = join(CONTENTS_DIR, "MacOS");
const BINARY_PATH = join(MACOS_DIR, MACOS_FIXTURE_APP_NAME);
const PLIST_PATH = join(CONTENTS_DIR, "Info.plist");

const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>${MACOS_FIXTURE_APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${MACOS_FIXTURE_BUNDLE_ID}</string>
  <key>CFBundleName</key>
  <string>${MACOS_FIXTURE_APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
`;

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** Every fixture copy LaunchServices knows about (a removed worktree's copy stays registered until unregistered). */
export function registeredFixtureCopies() {
  if (!existsSync(LSREGISTER)) return [];
  const dump = execFileSync(LSREGISTER, ["-dump"], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const pattern = new RegExp(`^path:\\s+(.*/${MACOS_FIXTURE_APP_NAME}\\.app)(?:\\s+\\(0x[0-9a-f]+\\))?\\s*$`, "gm");
  return [...new Set([...dump.matchAll(pattern)].map((m) => m[1]))];
}

/**
 * Registers this build with LaunchServices, and unregisters every other copy of the fixture (#196). Every worktree
 * builds its own copy under the same bundle id, and `agent-desktop launch` takes only a bundle id or name, so with
 * several copies registered macOS may start a stale one, or one whose folder is gone, which then shows no window.
 * Only fixture entries are touched. Tests call this while holding the desktop lock (lock.mjs).
 */
function registerOnlyThisCopy() {
  if (!existsSync(LSREGISTER)) return;
  for (const path of registeredFixtureCopies()) {
    if (path !== APP_BUNDLE_PATH) execFileSync(LSREGISTER, ["-u", path], { stdio: "ignore" });
  }
  execFileSync(LSREGISTER, ["-f", APP_BUNDLE_PATH], { stdio: "ignore" });
}

/**
 * Compiles the native macOS AppKit fixture app into `.build/TaskwrightFixture.app`.
 * Skips recompilation when the binary is newer than `InvoiceFixture.swift`.
 */
export function buildMacosFixtureApp({ force = false } = {}) {
  if (process.platform !== "darwin") {
    throw new Error("The macOS fixture app can only be built on macOS (darwin).");
  }

  mkdirSync(MACOS_DIR, { recursive: true });
  writeFileSync(PLIST_PATH, INFO_PLIST, "utf8");

  const needsBuild = force || !existsSync(BINARY_PATH) || statSync(BINARY_PATH).mtimeMs < statSync(SOURCE_PATH).mtimeMs;

  if (needsBuild) {
    execFileSync("swiftc", ["-O", "-framework", "AppKit", SOURCE_PATH, "-o", BINARY_PATH], {
      stdio: "inherit",
    });
  }

  registerOnlyThisCopy();

  return {
    appName: MACOS_FIXTURE_APP_NAME,
    bundleId: MACOS_FIXTURE_BUNDLE_ID,
    appPath: APP_BUNDLE_PATH,
    binaryPath: BINARY_PATH,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const built = buildMacosFixtureApp({ force: process.argv.includes("--force") });
  console.log(`Built ${built.appPath} (${built.bundleId})`);
}
