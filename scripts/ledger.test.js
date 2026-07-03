"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ledger = require("./lib/ledger.js");

function makeWorkspace(root) {
  const ws = path.join(root, ".hpc", "workspace");
  fs.mkdirSync(path.join(ws, "manifest", "epics"), { recursive: true });
  fs.mkdirSync(path.join(ws, "manifest", "contracts"), { recursive: true });
  fs.mkdirSync(path.join(ws, "input"), { recursive: true });
  fs.writeFileSync(path.join(ws, "manifest", "manifest.yaml"), "status: APPROVED\n");
  fs.writeFileSync(path.join(ws, "manifest", "epics", "EPIC-001.yaml"), "epic_id: EPIC-001\ntitle: Auth\n");
  fs.writeFileSync(path.join(ws, "manifest", "contracts", "CONTRACT-AUTH-001.yaml"),
    "contract_id: CONTRACT-AUTH-001\nsurface:\n  - kind: METHOD\n    name: login\n");
  fs.writeFileSync(path.join(ws, "input", "deferred-scope.yaml"), "deferred:\n  - id: DEF-001\n");
  fs.writeFileSync(path.join(ws, "ACCEPTANCE-REPORT.md"), "# ACCEPTANCE-REPORT: PASS\n");
  return ws;
}

test("archiveBuild copies artifacts and writes a summary", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const ws = makeWorkspace(root);
  const res = ledger.archiveBuild(root, "build-1", ws);
  assert.strictEqual(res.buildId, "build-1");
  assert.ok(fs.existsSync(path.join(root, ".hpc", "ledger", "build-1", "manifest", "manifest.yaml")));
  assert.ok(fs.existsSync(path.join(root, ".hpc", "ledger", "build-1", "manifest", "epics", "EPIC-001.yaml")));
  assert.ok(fs.existsSync(path.join(root, ".hpc", "ledger", "build-1", "summary.json")));
  const summary = ledger.loadSummary(root, "build-1");
  assert.strictEqual(summary.acceptance, "PASS");
  assert.strictEqual(summary.counts.epics, 1);
  assert.strictEqual(summary.counts.contracts, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test("archiveBuild skips missing artifacts without failing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const ws = path.join(root, ".hpc", "workspace");
  fs.mkdirSync(path.join(ws, "manifest"), { recursive: true });
  fs.writeFileSync(path.join(ws, "manifest", "manifest.yaml"), "status: APPROVED\n");
  const res = ledger.archiveBuild(root, "build-1", ws);
  assert.ok(res.artifacts.includes("manifest/manifest.yaml"));
  assert.strictEqual(ledger.loadSummary(root, "build-1").acceptance, "not-run");
  fs.rmSync(root, { recursive: true, force: true });
});

test("latestBuild returns the most recent archive, null when empty", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  assert.strictEqual(ledger.latestBuild(root), null);
  const ws = makeWorkspace(root);
  ledger.archiveBuild(root, "build-1", ws, { clock: () => "2026-07-01T00:00:00Z" });
  ledger.archiveBuild(root, "build-2", ws, { clock: () => "2026-07-02T00:00:00Z" });
  assert.strictEqual(ledger.latestBuild(root).build_id, "build-2");
  assert.strictEqual(ledger.listBuilds(root).length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});
