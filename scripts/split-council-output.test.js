// scripts/split-council-output.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const yaml = require("js-yaml");

const SCRIPT = path.join(__dirname, "split-council-output.js");

function mkManifestDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sco-"));
  const manifestDir = path.join(root, "manifest");
  fs.mkdirSync(manifestDir, { recursive: true });
  return { root, manifestDir };
}

function runSplit(inputFile, manifestDir, tier) {
  return execFileSync(
    "node",
    [SCRIPT, "--input", inputFile, "--manifest-dir", manifestDir, "--tier", tier],
    { encoding: "utf-8" }
  );
}

test("csuite deferred_continuity block splits to manifest/deferred-continuity.yaml", () => {
  const { root, manifestDir } = mkManifestDir();
  const input = path.join(root, "csuite-output.yaml");
  fs.writeFileSync(
    input,
    [
      "epics:",
      "  - epic_id: EPIC-001",
      "    title: Auth",
      "deferred_continuity:",
      "  items:",
      "    - id: DEF-001",
      "      disposition: addressed",
      "      addressed_by: EPIC-002",
      "    - id: DEF-002",
      "      disposition: re-deferred",
      '      reason: "depends on external mTLS infra"',
      "",
    ].join("\n")
  );

  runSplit(input, manifestDir, "csuite");

  const doc = yaml.load(fs.readFileSync(path.join(manifestDir, "deferred-continuity.yaml"), "utf-8"));
  assert.strictEqual(doc.items.length, 2);
  assert.strictEqual(doc.items[0].disposition, "addressed");
  assert.strictEqual(doc.items[0].addressed_by, "EPIC-002");
  assert.strictEqual(doc.items[1].disposition, "re-deferred");
  assert.strictEqual(doc.items[1].reason, "depends on external mTLS infra");

  // Sanity: the epics section still splits normally alongside the new block.
  const epicDoc = yaml.load(fs.readFileSync(path.join(manifestDir, "epics", "EPIC-001.yaml"), "utf-8"));
  assert.strictEqual(epicDoc.epic_id, "EPIC-001");

  fs.rmSync(root, { recursive: true, force: true });
});

test("csuite output with no deferred_continuity block does not write deferred-continuity.yaml", () => {
  const { root, manifestDir } = mkManifestDir();
  const input = path.join(root, "csuite-output.yaml");
  fs.writeFileSync(input, ["epics:", "  - epic_id: EPIC-001", "    title: Auth", ""].join("\n"));

  runSplit(input, manifestDir, "csuite");

  assert.strictEqual(fs.existsSync(path.join(manifestDir, "deferred-continuity.yaml")), false);

  fs.rmSync(root, { recursive: true, force: true });
});

test("engineer output with deferred_continuity block does NOT write deferred-continuity.yaml (tier-gated)", () => {
  const { root, manifestDir } = mkManifestDir();
  const input = path.join(root, "engineer-output.yaml");
  fs.writeFileSync(
    input,
    [
      "tasks:",
      "  - task_id: TASK-API-001",
      "    file_path: src/api/index.ts",
      "deferred_continuity:",
      "  items:",
      "    - id: DEF-001",
      "      disposition: re-deferred",
      '      reason: "needs investigation"',
      "",
    ].join("\n")
  );

  runSplit(input, manifestDir, "engineer");

  // The file should NOT exist because the handler is gated to csuite only
  assert.strictEqual(fs.existsSync(path.join(manifestDir, "deferred-continuity.yaml")), false);

  // But the task should still split normally
  const taskDoc = yaml.load(fs.readFileSync(path.join(manifestDir, "tasks", "TASK-API-001.yaml"), "utf-8"));
  assert.strictEqual(taskDoc.task_id, "TASK-API-001");

  fs.rmSync(root, { recursive: true, force: true });
});
