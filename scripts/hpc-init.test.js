// scripts/hpc-init.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync, execFileSync } = require("child_process");

const SCRIPT = path.join(__dirname, "hpc-init.js");

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "hpcinit-")); }
function run(args, cwd, env) {
  return execFileSync("node", [SCRIPT, ...args], {
    cwd, encoding: "utf-8",
    env: { ...process.env, HPC_REGISTRY: path.join(cwd, "registry.json"), ...(env || {}) },
  }).trim();
}
function git(dir, cmd) { return execSync(`git ${cmd}`, { cwd: dir, encoding: "utf-8" }).trim(); }

test("init on a fresh empty dir creates project, git repo, branch, workspace", () => {
  const root = tmp();
  const out = run(["--target-dir", root, "--build-id", "build-1"], root);
  const last = out.split("\n").pop();
  assert.match(last, /^ok:project=.*,build=build-1,branch=hpc\/build-1,workspace=/);
  assert.ok(fs.existsSync(path.join(root, ".hpc", "project.json")));
  assert.ok(fs.existsSync(path.join(root, ".hpc", "workspace", "workspace.json")));
  assert.ok(fs.existsSync(path.join(root, ".hpc", "workspace", "manifest", "epics")));
  assert.strictEqual(git(root, "rev-parse --abbrev-ref HEAD"), "hpc/build-1");
  const wsMeta = JSON.parse(fs.readFileSync(path.join(root, ".hpc", "workspace", "workspace.json"), "utf-8"));
  assert.strictEqual(wsMeta.build_id, "build-1");
  assert.strictEqual(path.resolve(wsMeta.project_root), path.resolve(root));
  assert.ok(fs.readFileSync(path.join(root, ".gitignore"), "utf-8").includes(".hpc/"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("init on an existing dirty git repo fails without --commit-baseline", () => {
  const root = tmp();
  git(root, "init -q");
  fs.writeFileSync(path.join(root, "a.txt"), "hello\n");
  assert.throws(() => run(["--target-dir", root, "--build-id", "build-1"], root), /dirty_tree/);
  const out = run(["--target-dir", root, "--build-id", "build-1", "--commit-baseline"], root);
  assert.match(out.split("\n").pop(), /^ok:/);
  assert.match(git(root, "log --oneline -1"), /baseline before build-1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("init refuses a live workspace for a different build unless archived", () => {
  const root = tmp();
  run(["--target-dir", root, "--build-id", "build-1"], root);
  assert.throws(() => run(["--target-dir", root, "--build-id", "build-2"], root), /workspace_exists/);
  // --resume re-enters the SAME build
  const out = run(["--target-dir", root, "--build-id", "build-1", "--resume"], root);
  assert.match(out.split("\n").pop(), /build=build-1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("auto build id increments from ledger history", () => {
  const root = tmp();
  run(["--target-dir", root, "--build-id", "build-1"], root);
  // simulate finalize: archive + remove workspace, back to main-ish state
  const ledger = require("./lib/ledger.js");
  ledger.archiveBuild(root, "build-1", path.join(root, ".hpc", "workspace"));
  fs.rmSync(path.join(root, ".hpc", "workspace"), { recursive: true, force: true });
  const out = run(["--target-dir", root], root);
  assert.match(out.split("\n").pop(), /build=build-2/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("legacy sibling workspaces produce a warn line", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "hpc-workspace-2"), { recursive: true });
  const out = run(["--target-dir", root, "--build-id", "build-1"], root);
  assert.match(out, /warn:legacy_workspaces:.*hpc-workspace-2/);
  fs.rmSync(root, { recursive: true, force: true });
});
