// SPDX-License-Identifier: Apache-2.0
// Unit tests for scripts/clean-local.mjs (#198): node --test scripts/clean-local.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { staleLock, staleRegistrations, staleTempFolders } from "./clean-local.mjs";

test("finds only Taskwright's temp folders, and only those older than an hour", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-local-test-"));
  try {
    const old = Date.now() / 1000 - 2 * 3600;
    for (const name of [
      "tw-journal-abc",
      "taskwright-doctor-x",
      "playwright-artifacts-1",
      "tw-recent",
      "my-own-stuff",
    ]) {
      mkdirSync(join(dir, name));
      if (name !== "tw-recent") utimesSync(join(dir, name), old, old);
    }
    const found = staleTempFolders(dir)
      .map((p) => p.slice(dir.length + 1))
      .sort();
    assert.deepEqual(found, ["playwright-artifacts-1", "taskwright-doctor-x", "tw-journal-abc"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("finds fixture registrations whose folder is gone", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-local-test-"));
  try {
    const kept = join(dir, "TaskwrightFixture.app");
    mkdirSync(kept);
    assert.deepEqual(staleRegistrations([kept, join(dir, "gone", "TaskwrightFixture.app")]), [
      join(dir, "gone", "TaskwrightFixture.app"),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("treats the desktop lock as stale only when its owner has exited", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-local-test-"));
  try {
    const lock = join(dir, "desktop-tests.lock");
    assert.equal(staleLock(lock), undefined); // no lock
    mkdirSync(lock);
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: process.pid }));
    assert.equal(staleLock(lock), undefined); // held by a live process (this one)
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    assert.equal(staleLock(lock), lock); // its owner is gone
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
