// scripts/prior-build-preflight.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const yaml = require("js-yaml");
const ledger = require("./lib/ledger.js");

const SCRIPT = path.join(__dirname, "prior-build-preflight.js");

function seedLedger(root) {
  const ws = path.join(root, "old-ws");
  fs.mkdirSync(path.join(ws, "manifest", "epics"), { recursive: true });
  fs.mkdirSync(path.join(ws, "manifest", "contracts"), { recursive: true });
  fs.mkdirSync(path.join(ws, "input"), { recursive: true });
  fs.writeFileSync(path.join(ws, "manifest", "manifest.yaml"), "status: APPROVED\n");
  fs.writeFileSync(path.join(ws, "manifest", "epics", "EPIC-001.yaml"), "epic_id: EPIC-001\ntitle: Auth\n");
  fs.writeFileSync(path.join(ws, "manifest", "contracts", "CONTRACT-AUTH-001.yaml"), [
    "contract_id: CONTRACT-AUTH-001",
    "surface:",
    "  - kind: METHOD",
    "    name: login",
    "  - kind: ENDPOINT",
    "    name: POST /api/login",
  ].join("\n") + "\n");
  // Real shape written by scripts/extract-acceptance.js (~L246): yaml.dump({ acceptance_criteria: normalized }).
  fs.writeFileSync(path.join(ws, "manifest", "acceptance-criteria.yaml"), yaml.dump({
    acceptance_criteria: [{
      id: "AC-001",
      source: "REQ-001: Login",
      text: "login flow returns a session cookie",
      classification: "observable",
      judgeable_directly: true,
      requires_subcriteria: false,
    }],
  }));
  // Real shape written by scripts/corpus-filter.js (~L260-261): yaml.dump({ deferred_scope: deferredList }).
  // DEF-002 uses a legacy hand-authored item shape (title/disposition, no summary) to cover the
  // per-item fallback mapping alongside the real-writer item.
  fs.writeFileSync(path.join(ws, "input", "deferred-scope.yaml"), yaml.dump({
    deferred_scope: [
      {
        id: "DEF-001",
        corpus_sections: ["Real-time notifications"],
        summary: "mTLS tunnel support",
        rationale: "Depends on cert infra",
        depends_on_current_build: ["Auth system"],
        suggested_future_epic: "Build 2",
        rough_task_estimate: 5,
      },
      { id: "DEF-002", title: "Legacy-shaped item", disposition: "next-build" },
    ],
  }));
  fs.writeFileSync(path.join(ws, "ACCEPTANCE-REPORT.md"), "# ACCEPTANCE-REPORT: PASS\n");
  ledger.archiveBuild(root, "build-1", ws);
}

// Legacy/hand-authored top-level key shape (`deferred:` / `criteria:`), predating the real
// corpus-filter.js / extract-acceptance.js writers, to confirm the reader still falls back to it.
function seedLedgerLegacyTopLevelKeys(root) {
  const ws = path.join(root, "old-ws");
  fs.mkdirSync(path.join(ws, "manifest", "epics"), { recursive: true });
  fs.mkdirSync(path.join(ws, "manifest", "contracts"), { recursive: true });
  fs.mkdirSync(path.join(ws, "input"), { recursive: true });
  fs.writeFileSync(path.join(ws, "manifest", "manifest.yaml"), "status: APPROVED\n");
  fs.writeFileSync(path.join(ws, "manifest", "epics", "EPIC-001.yaml"), "epic_id: EPIC-001\ntitle: Auth\n");
  fs.writeFileSync(path.join(ws, "manifest", "contracts", "CONTRACT-AUTH-001.yaml"), [
    "contract_id: CONTRACT-AUTH-001",
    "surface:",
    "  - kind: METHOD",
    "    name: login",
    "  - kind: ENDPOINT",
    "    name: POST /api/login",
  ].join("\n") + "\n");
  fs.writeFileSync(path.join(ws, "manifest", "acceptance-criteria.yaml"), yaml.dump({
    criteria: [{ id: "AC-001", text: "login flow returns a session cookie", classification: "observable" }],
  }));
  fs.writeFileSync(path.join(ws, "input", "deferred-scope.yaml"), yaml.dump({
    deferred: [{ id: "DEF-001", title: "mTLS tunnel", disposition: "next-build" }],
  }));
  fs.writeFileSync(path.join(ws, "ACCEPTANCE-REPORT.md"), "# ACCEPTANCE-REPORT: PASS\n");
  ledger.archiveBuild(root, "build-1", ws);
}

test("preflight compiles prior-build.yaml from the latest ledger entry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbp-"));
  seedLedger(root);
  const wsDir = path.join(root, ".hpc", "workspace");
  fs.mkdirSync(path.join(wsDir, "manifest"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "workspace.json"), JSON.stringify({ project_root: root, build_id: "build-2" }));
  const out = execFileSync("node", [SCRIPT], { cwd: wsDir, encoding: "utf-8" }).trim();
  assert.match(out.split("\n").pop(), /^ok:prior=build-1,contracts=1,deferred=2$/);
  const doc = yaml.load(fs.readFileSync(path.join(wsDir, "manifest", "prior-build.yaml"), "utf-8"));
  assert.strictEqual(doc.prior_build.build_id, "build-1");
  assert.strictEqual(doc.prior_build.acceptance, "PASS");
  assert.deepStrictEqual(doc.prior_build.epics, [{ id: "EPIC-001", title: "Auth" }]);
  assert.deepStrictEqual(doc.prior_build.contracts[0].symbols.sort(),
    ["ENDPOINT:POST /api/login", "METHOD:login"]);
  // Output shape stays {id, title, disposition} even though the real writer's items are
  // {id, corpus_sections, summary, rationale, depends_on_current_build, suggested_future_epic,
  // rough_task_estimate} — `title` is sourced from `summary`.
  assert.deepStrictEqual(doc.prior_build.deferred[0], { id: "DEF-001", title: "mTLS tunnel support", disposition: "" });
  // Legacy hand-authored item (no `summary`) still falls back to `title`/`disposition`.
  assert.deepStrictEqual(doc.prior_build.deferred[1], { id: "DEF-002", title: "Legacy-shaped item", disposition: "next-build" });
  assert.strictEqual(doc.regression_criteria[0].id, "AC-001");
  assert.strictEqual(doc.regression_criteria[0].text, "login flow returns a session cookie");
  fs.rmSync(root, { recursive: true, force: true });
});

test("preflight falls back to legacy top-level keys (deferred:/criteria:) for hand-authored archives", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbp-"));
  seedLedgerLegacyTopLevelKeys(root);
  const wsDir = path.join(root, ".hpc", "workspace");
  fs.mkdirSync(path.join(wsDir, "manifest"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "workspace.json"), JSON.stringify({ project_root: root, build_id: "build-2" }));
  const out = execFileSync("node", [SCRIPT], { cwd: wsDir, encoding: "utf-8" }).trim();
  assert.match(out.split("\n").pop(), /^ok:prior=build-1,contracts=1,deferred=1$/);
  const doc = yaml.load(fs.readFileSync(path.join(wsDir, "manifest", "prior-build.yaml"), "utf-8"));
  assert.deepStrictEqual(doc.prior_build.deferred[0], { id: "DEF-001", title: "mTLS tunnel", disposition: "next-build" });
  assert.strictEqual(doc.regression_criteria[0].id, "AC-001");
  assert.strictEqual(doc.regression_criteria[0].text, "login flow returns a session cookie");
  fs.rmSync(root, { recursive: true, force: true });
});

test("preflight is a no-op with no ledger (first build)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbp-"));
  const wsDir = path.join(root, ".hpc", "workspace");
  fs.mkdirSync(path.join(wsDir, "manifest"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "workspace.json"), JSON.stringify({ project_root: root, build_id: "build-1" }));
  const out = execFileSync("node", [SCRIPT], { cwd: wsDir, encoding: "utf-8" }).trim();
  assert.match(out.split("\n").pop(), /^ok:no-prior-build$/);
  const doc = yaml.load(fs.readFileSync(path.join(wsDir, "manifest", "prior-build.yaml"), "utf-8"));
  assert.strictEqual(doc.prior_build, null);
  fs.rmSync(root, { recursive: true, force: true });
});
