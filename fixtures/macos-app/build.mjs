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

  // Register the bundle with LaunchServices so `agent-desktop launch <bundleId>` resolves it.
  const lsregister =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  if (existsSync(lsregister)) {
    execFileSync(lsregister, ["-f", APP_BUNDLE_PATH], { stdio: "ignore" });
  }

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
