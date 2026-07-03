#!/usr/bin/env node
"use strict";
/**
 * hpc-init.js — Step 0: bind the run to ONE canonical project tree.
 *
 * Resolves (or creates) the project identity at --target-dir, ensures a git
 * repo with a recorded baseline commit, creates the build branch
 * `hpc/<buildId>`, and creates the workspace at <projectRoot>/.hpc/workspace/
 * with a workspace.json binding {project, build, root, branch, baseline}.
 *
 * This is the structural fix for enumerated sibling silos: the workspace path
 * is fixed, bound at run START (not deploy time), and a live workspace for a
 * different build refuses to be clobbered — it must be archived to the ledger
 * (build-ledger.js) first.
 *
 * Flags:
 *   --target-dir <dir>      project root (default: cwd; walks up to an existing .hpc/project.json)
 *   --project-id <id>       bind to a registered project explicitly
 *   --name <name>           project name when creating
 *   --build-id <id>         default: build-<n+1> from ledger + project history
 *   --resume                re-enter an existing workspace/branch for the SAME build
 *   --commit-baseline       auto-commit a dirty tree as the baseline
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const project = require("./lib/project.js");
const ledger = require("./lib/ledger.js");

// err lines go to BOTH streams: stdout is the orchestrator protocol channel
// (last line must be ok:/err:), stderr is what execFileSync surfaces in a
// thrown error's message.
function fail(msg) {
  console.log(msg);
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (["resume", "commit-baseline"].includes(key)) { args[key] = true; }
    else { args[key] = argv[i + 1]; i++; }
  }
  return args;
}

function git(root, argv, allowFail) {
  try {
    return execFileSync("git", argv, { cwd: root, encoding: "utf-8" }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw e;
  }
}

function nextBuildId(projectRoot, proj) {
  let max = 0;
  const ids = ledger.listBuilds(projectRoot).map(s => s.build_id)
    .concat(((proj && proj.builds) || []).map(b => b.build_id));
  for (const id of ids) {
    const m = /^build-(\d+)$/.exec(String(id));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `build-${max + 1}`;
}

function ensureGitignoreHpc(root) {
  const gi = path.join(root, ".gitignore");
  const cur = fs.existsSync(gi) ? fs.readFileSync(gi, "utf-8") : "";
  if (!cur.split("\n").some(l => l.trim() === ".hpc/")) {
    fs.writeFileSync(gi, cur + (cur.endsWith("\n") || cur === "" ? "" : "\n") + ".hpc/\n");
  }
}

const WORKSPACE_SUBDIRS = [
  "input",
  "manifest/epics", "manifest/task-groups", "manifest/tasks", "manifest/contracts", "manifest/deliberations",
  "store", "wiki", "output",
];

function main() {
  const args = parseArgs(process.argv.slice(2));
  const targetDir = path.resolve(args["target-dir"] || ".");

  // 1. Project identity (create or reuse — lib/project.js walks up for an existing one).
  const resolved = project.resolve({
    targetDir,
    projectId: args["project-id"],
    name: args.name,
    registryPath: process.env.HPC_REGISTRY,
  });
  const root = resolved.projectRoot;
  const buildId = args["build-id"] || nextBuildId(root, resolved.project);

  // 2. Legacy enumerated-workspace detection (warn only).
  const legacy = [];
  for (const dir of [root, path.dirname(root)]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (/^hpc-workspace/.test(n) && fs.statSync(path.join(dir, n)).isDirectory()) {
        legacy.push(path.join(dir, n));
      }
    }
  }
  if (legacy.length) console.log(`warn:legacy_workspaces:${legacy.join(",")} — archive with build-ledger.js and delete; new builds use .hpc/workspace/`);

  // 3. Git: repo + clean baseline + build branch.
  //    Rule 2 distinguishes two cases: a brand-new repo (git init here) gets an
  //    unconditional baseline commit of whatever tree exists (including files
  //    hpc-init itself just wrote, e.g. .gitignore) — no flag required. An
  //    already-existing repo that is dirty errs unless --commit-baseline.
  const hadRepo = !!git(root, ["rev-parse", "--is-inside-work-tree"], true);
  if (!hadRepo) git(root, ["init", "-q"]);
  ensureGitignoreHpc(root);
  if (hadRepo) {
    const dirty = git(root, ["status", "--porcelain"], true);
    if (dirty && dirty.length) {
      if (!args["commit-baseline"]) {
        fail(`err:dirty_tree:${dirty.split("\n").length} uncommitted change(s) — commit/stash them, or pass --commit-baseline to snapshot the tree as the build baseline`);
      }
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", `hpc: baseline before ${buildId}`]);
    }
    if (!git(root, ["rev-parse", "HEAD"], true)) {
      git(root, ["commit", "-q", "--allow-empty", "-m", `hpc: baseline before ${buildId} (empty tree)`]);
    }
  } else {
    git(root, ["add", "-A"]);
    const staged = git(root, ["status", "--porcelain"], true);
    if (staged && staged.length) {
      git(root, ["commit", "-q", "-m", `hpc: baseline before ${buildId}`]);
    } else {
      git(root, ["commit", "-q", "--allow-empty", "-m", `hpc: baseline before ${buildId} (empty tree)`]);
    }
  }
  const baseline = git(root, ["rev-parse", "HEAD"], true) || "none";
  const branch = `hpc/${buildId}`;
  const branchExists = git(root, ["rev-parse", "--verify", "-q", branch], true) !== null;
  if (branchExists && !args.resume) {
    fail(`err:branch_exists:${branch} — pass --resume to continue that build, or pick a new --build-id`);
  }
  if (branchExists) git(root, ["checkout", "-q", branch]);
  else git(root, ["checkout", "-q", "-b", branch]);

  // 4. Workspace: fixed path, bound to this build.
  //    Truth table: no workspace -> create; same build + --resume -> ok (reuse);
  //    same build without --resume -> err; different build -> err (archive first).
  const ws = path.join(root, ".hpc", "workspace");
  const wsMetaPath = path.join(ws, "workspace.json");
  if (fs.existsSync(wsMetaPath)) {
    const meta = JSON.parse(fs.readFileSync(wsMetaPath, "utf-8"));
    if (meta.build_id !== buildId) {
      fail(`err:workspace_exists:build=${meta.build_id} — archive it first: node scripts/build-ledger.js archive --project-root ${root} --build-id ${meta.build_id} --workspace ${ws} then delete .hpc/workspace, or pass --resume to continue that build`);
    }
    if (!args.resume) {
      fail(`err:workspace_exists:build=${meta.build_id} — pass --resume to continue this build`);
    }
    // same build + --resume: fall through to ok:
  } else {
    for (const sub of WORKSPACE_SUBDIRS) fs.mkdirSync(path.join(ws, sub), { recursive: true });
    fs.writeFileSync(wsMetaPath, JSON.stringify({
      schema: 1,
      project_id: resolved.projectId,
      build_id: buildId,
      project_root: root,
      branch,
      baseline_commit: baseline,
      created_at: new Date().toISOString(),
    }, null, 2) + "\n");
  }

  // display-only short sha — workspace.json.baseline_commit carries the full sha (downstream steps read that, not this line)
  console.log(`ok:project=${resolved.projectId},build=${buildId},branch=${branch},workspace=${ws},baseline=${baseline.slice(0, 12)}`);
}

main();
