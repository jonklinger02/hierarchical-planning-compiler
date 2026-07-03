"use strict";
/**
 * ledger.js — per-project build ledger (.hpc/ledger/), dependency-free.
 *
 * The carry-forward memory between builds. At the end of build N the
 * workspace's planning + verification artifacts are archived to
 *   <projectRoot>/.hpc/ledger/<buildId>/
 * and build N+1's preflight (prior-build-preflight.js) reads the latest entry
 * so planning councils see what N shipped, deferred, and promised.
 *
 * Summaries are JSON (no YAML dep here); archived artifacts keep their
 * original YAML/MD form for the preflight to parse with js-yaml.
 */
const fs = require("fs");
const path = require("path");

// Workspace-relative artifacts worth carrying forward. Missing ones are
// skipped silently — a partial build still archives what it produced.
const ARCHIVE_LIST = [
  "manifest/manifest.yaml",
  "manifest/epics",
  "manifest/contracts",
  "manifest/acceptance-criteria.yaml",
  "manifest/deferred-continuity.yaml",
  "manifest/existing-tree.yaml",
  "manifest/build-commands.yaml",
  "input/deferred-scope.yaml",
  "wiki/verification-report.yaml",
  "wiki/deploy-log.yaml",
  "output/wiki/e2e-report.yaml",
  "output/wiki/BUILD-REPORT.md",
  "ACCEPTANCE-REPORT.md",
];

function ledgerDir(projectRoot) { return path.join(projectRoot, ".hpc", "ledger"); }
function buildDir(projectRoot, buildId) { return path.join(ledgerDir(projectRoot), buildId); }

function nowIso(clock) {
  if (typeof clock === "function") return clock();
  return new Date().toISOString();
}

function countYamlFiles(dir) {
  try { return fs.readdirSync(dir).filter(f => f.endsWith(".yaml")).length; } catch { return 0; }
}

function readAcceptance(workspaceDir) {
  try {
    const head = fs.readFileSync(path.join(workspaceDir, "ACCEPTANCE-REPORT.md"), "utf-8").slice(0, 400);
    if (/\bPASS\b/.test(head)) return "PASS";
    if (/\bFAIL\b/.test(head)) return "FAIL";
  } catch { /* absent */ }
  return "not-run";
}

function archiveBuild(projectRoot, buildId, workspaceDir, opts) {
  opts = opts || {};
  const dest = buildDir(projectRoot, buildId);
  fs.mkdirSync(dest, { recursive: true });
  const artifacts = [];
  for (const rel of ARCHIVE_LIST) {
    const src = path.join(workspaceDir, rel);
    if (!fs.existsSync(src)) continue;
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(src, to, { recursive: true });
    artifacts.push(rel);
  }
  const summary = {
    schema: 1,
    build_id: buildId,
    archived_at: nowIso(opts.clock),
    acceptance: readAcceptance(workspaceDir),
    artifacts,
    counts: {
      epics: countYamlFiles(path.join(dest, "manifest", "epics")),
      contracts: countYamlFiles(path.join(dest, "manifest", "contracts")),
    },
  };
  fs.writeFileSync(path.join(dest, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  return { buildId, dir: dest, artifacts, summary };
}

function loadSummary(projectRoot, buildId) {
  try { return JSON.parse(fs.readFileSync(path.join(buildDir(projectRoot, buildId), "summary.json"), "utf-8")); }
  catch { return null; }
}

function listBuilds(projectRoot) {
  let entries = [];
  try { entries = fs.readdirSync(ledgerDir(projectRoot)); } catch { return []; }
  return entries
    .map(id => loadSummary(projectRoot, id))
    .filter(Boolean)
    .sort((a, b) => String(a.archived_at).localeCompare(String(b.archived_at)));
}

function latestBuild(projectRoot) {
  const all = listBuilds(projectRoot);
  return all.length ? all[all.length - 1] : null;
}

module.exports = { ledgerDir, buildDir, archiveBuild, loadSummary, listBuilds, latestBuild, ARCHIVE_LIST };
