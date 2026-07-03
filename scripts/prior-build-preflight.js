#!/usr/bin/env node
"use strict";
/**
 * prior-build-preflight.js — Step 1e: compile build N-1's ledger entry into
 * manifest/prior-build.yaml so every planning council sees what the previous
 * build shipped, deferred, and promised.
 *
 * Greenfield/first build: writes `prior_build: null` and prints
 * ok:no-prior-build — every downstream consumer (council prompts, gates)
 * treats that as an automatic no-op.
 */
const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");
const ledger = require("./lib/ledger.js");
const project = require("./lib/project.js");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}

function defaultProjectRoot() {
  try {
    const meta = JSON.parse(fs.readFileSync("workspace.json", "utf-8"));
    if (meta.project_root) return meta.project_root;
  } catch { /* fall through */ }
  return path.resolve("..", "..");
}

function loadYamlSafe(p) {
  try { return yaml.load(fs.readFileSync(p, "utf-8")); } catch { return null; }
}

function readEpics(archiveDir) {
  const dir = path.join(archiveDir, "manifest", "epics");
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".yaml")); } catch { return []; }
  return files.map(f => {
    const doc = loadYamlSafe(path.join(dir, f)) || {};
    return { id: doc.epic_id || doc.id || f.replace(".yaml", ""), title: doc.title || doc.name || "" };
  });
}

function readContracts(archiveDir) {
  const dir = path.join(archiveDir, "manifest", "contracts");
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".yaml")); } catch { return []; }
  return files.map(f => {
    const doc = loadYamlSafe(path.join(dir, f)) || {};
    const symbols = (Array.isArray(doc.surface) ? doc.surface : [])
      .filter(s => s && s.kind && s.name)
      .map(s => `${String(s.kind).toUpperCase()}:${s.name}`);
    return { id: doc.contract_id || doc.id || f.replace(".yaml", ""), symbols };
  });
}

function readDeferred(archiveDir) {
  // Real writer: scripts/corpus-filter.js (~L260-261) writes
  // yaml.dump({ deferred_scope: deferredList }) with items shaped
  // {id, corpus_sections, summary, rationale, depends_on_current_build,
  //  suggested_future_epic, rough_task_estimate}. Fall back to the legacy
  // `deferred` key / bare-array / hand-authored {title, description,
  // disposition} shape for older or hand-written files.
  const doc = loadYamlSafe(path.join(archiveDir, "input", "deferred-scope.yaml")) || {};
  const items = Array.isArray(doc.deferred_scope) ? doc.deferred_scope
    : (Array.isArray(doc.deferred) ? doc.deferred
    : (Array.isArray(doc) ? doc : []));
  return items.map((d, i) => ({
    id: d.id || `DEF-${String(i + 1).padStart(3, "0")}`,
    title: d.summary || d.title || d.description || "",
    disposition: d.disposition || d.deferral_disposition || "",
  }));
}

function readRegressionCriteria(archiveDir) {
  // Real writer: scripts/extract-acceptance.js (~L246) writes
  // yaml.dump({ acceptance_criteria: normalized }) with items shaped
  // {id, source, text, classification, judgeable_directly,
  //  requires_subcriteria, subcriteria?}. Fall back to the legacy
  // `criteria` key for older or hand-authored files.
  const doc = loadYamlSafe(path.join(archiveDir, "manifest", "acceptance-criteria.yaml")) || {};
  const items = Array.isArray(doc.acceptance_criteria) ? doc.acceptance_criteria
    : (Array.isArray(doc.criteria) ? doc.criteria : []);
  return items.map(c => ({ id: c.id, text: c.text || c.criterion || "" })).filter(c => c.id);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectRoot = path.resolve(args["project-root"] || defaultProjectRoot());
  const manifestDir = args["manifest-dir"] || "manifest";
  const outPath = args.output || path.join(manifestDir, "prior-build.yaml");

  const latest = ledger.latestBuild(projectRoot);
  if (!latest) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, "prior_build: null\nregression_criteria: []\n");
    console.log("ok:no-prior-build");
    return;
  }

  const archiveDir = ledger.buildDir(projectRoot, latest.build_id);
  const proj = project.loadProject(projectRoot) || { builds: [] };
  const deployedFiles = {};
  const conflicts = [];
  for (const b of proj.builds || []) {
    deployedFiles[b.build_id] = (b.deployed_files || []).length;
    for (const c of b.conflicts || []) conflicts.push(typeof c === "string" ? c : c.path);
  }

  const contracts = readContracts(archiveDir);
  const deferred = readDeferred(archiveDir);
  const doc = {
    prior_build: {
      build_id: latest.build_id,
      archived_at: latest.archived_at,
      acceptance: latest.acceptance,
      epics: readEpics(archiveDir),
      contracts,
      deferred,
      deployed_files: deployedFiles,
      unresolved_conflicts: conflicts,
    },
    regression_criteria: readRegressionCriteria(archiveDir),
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, yaml.dump(doc, { lineWidth: 120 }));
  console.log(`ok:prior=${latest.build_id},contracts=${contracts.length},deferred=${deferred.length}`);
}

main();
