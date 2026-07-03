#!/usr/bin/env node
// Tests for scan-existing-tree.js — deterministic delta-build ground-truth scan.
// Uses node:test (built into Node ≥18) — no external deps.
//
// Run via:    node scan-existing-tree.test.js
// Or:        ./run-tests.sh

const test = require("node:test");
const assert = require("node:assert/strict");
const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const yaml = require("js-yaml");

const SCAN_SCRIPT = path.resolve(__dirname, "scan-existing-tree.js");

function makeTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hpc-scan-test-"));
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function rm(dir) { fs.rmSync(dir, { recursive: true, force: true }); }

// Run the scanner against a project root and return the parsed existing-tree.yaml.
function scan(projectRoot) {
  const manifestDir = fs.mkdtempSync(path.join(os.tmpdir(), "hpc-scan-md-"));
  const out = path.join(manifestDir, "existing-tree.yaml");
  execSync(
    `node "${SCAN_SCRIPT}" --manifest-dir "${manifestDir}" --project-root "${projectRoot}" --force`,
    { encoding: "utf-8" }
  );
  const doc = yaml.load(fs.readFileSync(out, "utf-8"));
  rm(manifestDir);
  return doc;
}

test.test("greenfield: empty/absent root → delta_build false, empty modules", () => {
  const root = makeTree({ "README.md": "# nothing buildable here\n" });
  try {
    const doc = scan(root);
    assert.equal(doc.delta_build, false);
    assert.deepEqual(doc.modules, []);
    assert.equal(doc.module_system, "none");
  } finally { rm(root); }
});

test.test("rust workspace: members glob expands to crates with package names", () => {
  const root = makeTree({
    "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n',
    "crates/boolean/Cargo.toml": '[package]\nname = "kernel"\n',
    "crates/boolean/src/matrix.rs": "fn f() {}\n",
    "crates/seam-io/Cargo.toml": '[package]\nname = "seam-io"\n',
    "crates/seam-io/src/lib.rs": "fn g() {}\n",
  });
  try {
    const doc = scan(root);
    assert.equal(doc.delta_build, true);
    assert.equal(doc.module_system, "rust-workspace");
    const byPath = Object.fromEntries(doc.modules.map(m => [m.path, m.name]));
    assert.equal(byPath["crates/boolean"], "kernel");   // real kernel lives at crates/boolean
    assert.equal(byPath["crates/seam-io"], "seam-io");
    assert.ok(doc.files.includes("crates/boolean/src/matrix.rs"));
  } finally { rm(root); }
});

test.test("js workspace: package.json workspaces become modules", () => {
  const root = makeTree({
    "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    "packages/api/package.json": JSON.stringify({ name: "@app/api" }),
    "packages/api/src/index.ts": "export const x = 1;\n",
    "packages/ui/package.json": JSON.stringify({ name: "@app/ui" }),
    "packages/ui/src/main.tsx": "export const y = 2;\n",
  });
  try {
    const doc = scan(root);
    assert.equal(doc.delta_build, true);
    assert.equal(doc.module_system, "js-workspace");
    const names = doc.modules.map(m => m.name).sort();
    assert.deepEqual(names, ["@app/api", "@app/ui"]);
  } finally { rm(root); }
});

test.test("python: top-level packages (with __init__.py) become modules", () => {
  const root = makeTree({
    "app/__init__.py": "",
    "app/main.py": "x = 1\n",
    "lib/__init__.py": "",
    "lib/util.py": "y = 2\n",
  });
  try {
    const doc = scan(root);
    assert.equal(doc.delta_build, true);
    assert.equal(doc.module_system, "python");
    const names = doc.modules.map(m => m.name).sort();
    assert.deepEqual(names, ["app", "lib"]);
  } finally { rm(root); }
});

test.test("skips node_modules / target / .git and honors simple .gitignore dirs", () => {
  const root = makeTree({
    "src/index.ts": "export const a = 1;\n",
    "node_modules/dep/index.js": "module.exports = {}\n",
    "target/debug/build.rs": "fn main() {}\n",
    "generated/big.ts": "export const g = 1;\n",
    ".gitignore": "generated\n",
  });
  try {
    const doc = scan(root);
    assert.ok(doc.files.includes("src/index.ts"));
    assert.ok(!doc.files.some(f => f.startsWith("node_modules/")));
    assert.ok(!doc.files.some(f => f.startsWith("target/")));
    assert.ok(!doc.files.some(f => f.startsWith("generated/")), "gitignored dir excluded");
  } finally { rm(root); }
});

test.test("generic fallback: source files but no recognized manifest → top-level dirs", () => {
  const root = makeTree({
    "service/handler.go": "package service\n",
    "shared/util.go": "package shared\n",
  });
  try {
    const doc = scan(root);
    assert.equal(doc.delta_build, true);
    assert.equal(doc.module_system, "generic");
    const paths = doc.modules.map(m => m.path).sort();
    assert.deepEqual(paths, ["service", "shared"]);
  } finally { rm(root); }
});
