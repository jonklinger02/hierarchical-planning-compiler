"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DEPLOY = path.resolve(__dirname, "deploy-output.js");

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "hpc-deploy-")); }
function write(p, c) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }
function read(p) { try { return fs.readFileSync(p, "utf-8"); } catch { return null; } }
function run(args) {
  try { return execFileSync("node", [DEPLOY, ...args], { encoding: "utf-8" }).trim(); }
  catch (e) { return ((e.stdout || "") + (e.stderr || "")).trim(); }
}

// A workspace fixture: hpc-workspace/{output,manifest}. Returns paths.
function fixture(stack) {
  const base = tmp();
  const ws = path.join(base, "hpc-workspace");
  const out = path.join(ws, "output");
  const man = path.join(ws, "manifest");
  write(path.join(man, "manifest.yaml"), `name: Demo\ntech_stack:\n${stack}`);
  return { base, ws, out, man, registry: path.join(base, "registry.json") };
}

test("deploy resolves a project, lands files at the canonical root, records the build", () => {
  const f = fixture("  - {language: typescript, role: ssr_app, framework: nextjs}\n");
  write(path.join(f.out, "app/page.tsx"), "export default () => null;\n");
  write(path.join(f.out, "components/Button.tsx"), "export const Button = () => null;\n");
  const target = path.join(f.base, "project");
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);
  assert.match(out, /ok:deployed=2,skipped=0,conflicts=0/);
  assert.ok(read(path.join(target, "app/page.tsx")), "file landed at canonical root");
  // project.json written + build recorded
  const proj = JSON.parse(read(path.join(target, ".hpc/project.json")));
  assert.strictEqual(proj.structure_profile, "nextjs-app");
  assert.strictEqual(proj.builds.length, 1);
  assert.strictEqual(proj.builds[0].build_id, "B1");
  assert.deepStrictEqual(proj.builds[0].deployed_files.sort(), ["app/page.tsx", "components/Button.tsx"]);
  // .gitignore excludes .hpc/
  assert.match(read(path.join(target, ".gitignore")) || "", /\.hpc\//);
});

test("re-deploying identical content is idempotent (all skipped:unchanged)", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  write(path.join(f.out, "src/routes/users.ts"), "export const r = 1;\n");
  const target = path.join(f.base, "project");
  run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);
  const out2 = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);
  assert.match(out2, /ok:deployed=0,skipped=1,conflicts=0/);
});

test("a second build into the SAME project extends the tree and reuses identity (un-silo)", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  const target = path.join(f.base, "project");
  write(path.join(f.out, "src/routes/users.ts"), "export const u = 1;\n");
  run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);
  // second build adds a new file
  fs.rmSync(path.join(f.out, "src/routes/users.ts"));
  write(path.join(f.out, "src/routes/orders.ts"), "export const o = 1;\n");
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B2"]);
  assert.match(out, /ok:deployed=1/);
  // both files coexist; one project, two builds
  assert.ok(read(path.join(target, "src/routes/users.ts")), "build-1 file still present");
  assert.ok(read(path.join(target, "src/routes/orders.ts")), "build-2 file added");
  const proj = JSON.parse(read(path.join(target, ".hpc/project.json")));
  assert.strictEqual(proj.builds.length, 2);
});

test("cross-build overwrite of another build's file is reported as a conflict", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  const target = path.join(f.base, "project");
  write(path.join(f.out, "src/routes/users.ts"), "v1\n");
  run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);
  write(path.join(f.out, "src/routes/users.ts"), "v2\n");  // B2 rewrites B1's file
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B2"]);
  assert.match(out, /conflicts=1/);
  assert.strictEqual(read(path.join(target, "src/routes/users.ts")), "v2\n", "latest build wins");
});

test("--no-project preserves legacy positional copy (no .hpc/)", () => {
  const f = fixture("  - {language: typescript}\n");
  write(path.join(f.out, "src/x.ts"), "1\n");
  const out = run(["--output-dir", f.out, "--no-project"]);   // default target = parent of hpc-workspace
  assert.match(out, /ok:deployed=1/);
  assert.ok(read(path.join(f.base, "src/x.ts")), "landed at positional default (parent of hpc-workspace)");
  assert.strictEqual(read(path.join(f.base, ".hpc/project.json")), null, "no project identity in legacy mode");
});

test("HPC-internal dirs and sidecars are skipped", () => {
  const f = fixture("  - {language: typescript}\n");
  write(path.join(f.out, "src/a.ts"), "1\n");
  write(path.join(f.out, "src/a.ts.symcheck.json"), "{}\n");
  write(path.join(f.out, "emulator/ports.json"), "{}\n");
  write(path.join(f.out, "node_modules/dep/index.js"), "1\n");
  const target = path.join(f.base, "project");
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry]);
  assert.match(out, /ok:deployed=1/);
  assert.strictEqual(read(path.join(target, "emulator/ports.json")), null);
  assert.strictEqual(read(path.join(target, "src/a.ts.symcheck.json")), null);
});

test("--normalize-layout relocates a straggler to the profile's standard dir", () => {
  const f = fixture("  - {language: typescript, role: ssr_app, framework: nextjs}\n");
  write(path.join(f.out, "src/widgets/Card.tsx"), "export const Card = () => null;\n");
  const target = path.join(f.base, "project");
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--normalize-layout"]);
  assert.match(out, /ok:deployed=1/);
  assert.ok(read(path.join(target, "components/widgets/Card.tsx")), "relocated under components/");
  assert.strictEqual(read(path.join(target, "src/widgets/Card.tsx")), null, "not at original path");
});

test("deploy --git-commit commits deployed files on the current branch and records deploy_commit", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  const target = path.join(f.base, "project");
  fs.mkdirSync(target, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: target });
  write(path.join(target, "README.md"), "hello\n");
  execFileSync("git", ["add", "-A"], { cwd: target });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: target });
  const baselineCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: target, encoding: "utf-8" }).trim();
  execFileSync("git", ["checkout", "-q", "-b", "hpc/build-1"], { cwd: target });

  // .hpc/workspace/workspace.json sits beside output/ (Task 2 layout).
  write(path.join(f.ws, "workspace.json"), JSON.stringify({
    project_root: target, build_id: "build-1", branch: "hpc/build-1", baseline_commit: baselineCommit,
  }));
  write(path.join(f.out, "src/index.ts"), "export const x = 1;\n");

  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "build-1", "--git-commit"]);
  assert.match(out, /^ok:deployed=1/);
  assert.match(out, /,commit=[0-9a-f]{12}/);

  const log = execFileSync("git", ["log", "-1", "--name-only", "--pretty=format:%H"], { cwd: target, encoding: "utf-8" });
  assert.match(log, /src\/index\.ts/);
  assert.match(log.split("\n")[0], /^[0-9a-f]{40}$/);

  const proj = JSON.parse(read(path.join(target, ".hpc/project.json")));
  assert.strictEqual(proj.builds.length, 1);
  assert.match(proj.builds[0].deploy_commit, /^[0-9a-f]{40}$/);
  assert.strictEqual(proj.builds[0].branch, "hpc/build-1");
  assert.strictEqual(proj.builds[0].baseline_commit, baselineCommit);
});

test("overwriting a prior build's file that drops exports is blocked", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  const target = path.join(f.base, "project");
  write(path.join(f.out, "src/auth.ts"), "export const login = 1;\nexport const logout = 1;\n");
  run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B1"]);

  // B2 rewrites src/auth.ts but drops the `logout` export.
  write(path.join(f.out, "src/auth.ts"), "export const login = 1;\n");
  const out = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B2"]);
  assert.match(out.split("\n").pop(), /^err:symbol_drops:1 file\(s\) blocked/);
  assert.strictEqual(
    read(path.join(target, "src/auth.ts")),
    "export const login = 1;\nexport const logout = 1;\n",
    "target file left unchanged"
  );
  const log = read(path.join(f.ws, "wiki", "deploy-log.yaml"));
  assert.match(log, /path:\s*"src\/auth\.ts"/);
  assert.match(log, /reason:\s*"symbol_drop_blocked:logout \(prior build B1\)"/);

  // --allow-symbol-drops overrides the block.
  const out2 = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "B2", "--allow-symbol-drops"]);
  assert.match(out2.split("\n").pop(), /^ok:deployed=1/);
  assert.match(out2, /conflicts=1/);
  assert.strictEqual(read(path.join(target, "src/auth.ts")), "export const login = 1;\n");
});

test("workspace.json project_root is preferred over the positional default", () => {
  const root = tmp();
  const ws = path.join(root, ".hpc", "workspace");
  const out = path.join(ws, "output");
  write(path.join(ws, "workspace.json"), JSON.stringify({ project_root: root, build_id: "build-1" }));
  write(path.join(out, "src/x.ts"), "export const x = 1;\n");
  const outLine = run(["--output-dir", out, "--no-project"]);
  assert.match(outLine, /^ok:deployed=1/);
  assert.ok(read(path.join(root, "src/x.ts")), "landed at workspace.json project_root");
  assert.strictEqual(read(path.join(root, ".hpc", "x.ts")), null, "did NOT land at the parent-of-parent (.hpc/) heuristic");
});

test("--git-commit with symbol-drop-blocked file commits only clean files, records build, fails with err:symbol_drops", () => {
  const f = fixture("  - {language: typescript, role: api_server, framework: express}\n");
  const target = path.join(f.base, "project");
  fs.mkdirSync(target, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: target });
  write(path.join(target, "README.md"), "hello\n");
  execFileSync("git", ["add", "-A"], { cwd: target });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: target });
  const baselineCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: target, encoding: "utf-8" }).trim();
  execFileSync("git", ["checkout", "-q", "-b", "hpc/build-1"], { cwd: target });

  // Build 1: deploy two exports
  write(path.join(f.ws, "workspace.json"), JSON.stringify({
    project_root: target, build_id: "build-1", branch: "hpc/build-1", baseline_commit: baselineCommit,
  }));
  write(path.join(f.out, "src/auth.ts"), "export const login = 1;\nexport const logout = 1;\n");
  write(path.join(f.out, "src/api.ts"), "export const query = 1;\n");
  const out1 = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "build-1", "--git-commit"]);
  assert.match(out1, /^ok:deployed=2/);

  // Build 2: clean file (api.ts v2) + symbol-drop-blocked file (auth.ts drops logout)
  fs.rmSync(path.join(f.out, "src/auth.ts"));
  fs.rmSync(path.join(f.out, "src/api.ts"));
  write(path.join(f.out, "src/auth.ts"), "export const login = 1;\n");  // drops logout
  write(path.join(f.out, "src/api.ts"), "export const query = 2;\n");  // clean update

  const out2 = run(["--output-dir", f.out, "--manifest-dir", f.man, "--target-dir", target, "--registry", f.registry, "--build-id", "build-2", "--git-commit"]);
  const lastLine = out2.split("\n").pop();
  assert.match(lastLine, /^err:symbol_drops:1/, "run exits 1 with symbol_drops error");

  // Git log must contain ONLY the clean file (api.ts), not the blocked one (auth.ts)
  const gitLog = execFileSync("git", ["log", "-1", "--name-only", "--pretty=format:%H"], { cwd: target, encoding: "utf-8" });
  assert.match(gitLog, /src\/api\.ts/, "clean file was committed");
  assert.strictEqual(gitLog.includes("src/auth.ts"), false, "blocked file was NOT committed");

  // Blocked file must remain unchanged (original B1 content)
  assert.strictEqual(
    read(path.join(target, "src/auth.ts")),
    "export const login = 1;\nexport const logout = 1;\n",
    "blocked file left unchanged at B1 content"
  );

  // Project JSON must record B2 with deploy_commit and only api.ts in deployed_files
  const proj = JSON.parse(read(path.join(target, ".hpc/project.json")));
  assert.strictEqual(proj.builds.length, 2);
  const b2 = proj.builds.find(b => b.build_id === "build-2");
  assert.ok(b2, "build-2 recorded");
  assert.match(b2.deploy_commit, /^[0-9a-f]{40}$/, "deploy_commit is 40-char sha");
  assert.deepStrictEqual(b2.deployed_files, ["src/api.ts"], "only clean file in deployed_files");
});
