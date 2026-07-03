#!/usr/bin/env node
/**
 * scan-existing-tree.js — Deterministic ground-truth scan of the real project tree (delta builds)
 *
 * HPC is designed for from-scratch builds, but it is frequently run as a DELTA
 * against an existing codebase. When that happens, the planning councils
 * (C-Suite → Director → Engineer) never see what already exists, so they plan a
 * parallel universe — e.g. inventing `crates/kernel/` beside the real kernel and
 * having workers reimplement it from scratch. This script closes that gap by
 * walking the real project tree BEFORE any council runs and emitting a
 * machine-readable ground-truth map that ships into every council bundle and is
 * enforced by Gate 5 (delta-placement).
 *
 * It is LLM-free and deterministic. On a greenfield build (no source at the
 * project root) it writes `delta_build: false` and an empty module map, so every
 * downstream delta guard (prompt rules, Gate 5) is an automatic no-op.
 *
 * Output: `manifest/existing-tree.yaml`
 *   delta_build: true|false
 *   project_root: <abs path>
 *   scanned_at_note: "deterministic snapshot — not LLM-generated"
 *   module_system: rust-workspace | js-workspace | python | generic | none
 *   modules:
 *     - path: "crates/boolean"        # relative to project_root
 *       name: "boolean"               # package/crate name (or basename)
 *       kind: rust-crate | js-package | python-package | directory
 *   top_level_dirs: [ ... ]           # first-segment dirs that contain source
 *   file_count: <int>
 *   files: [ ... ]                    # capped inventory (see --max-files)
 *
 * Usage:
 *   node scan-existing-tree.js --manifest-dir manifest/ \
 *     [--project-root <dir>] [--output manifest/existing-tree.yaml] \
 *     [--max-files <n>] [--force]
 *
 * --project-root defaults to the parent of the workspace (parent of manifest-dir's
 * parent), matching deploy-output.js's default deploy target.
 */

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

// Directories never treated as project source — build artifacts, deps, VCS,
// and HPC's own scratch. Matched by basename at any depth.
const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "target",
  "__pycache__", ".venv", "venv", ".next", ".nuxt", "coverage", ".hpc",
  ".pytest_cache", ".mypy_cache", ".turbo", ".cache", "out", "vendor",
]);

// Source-ish extensions that mark a tree as "real code" (delta detection) and
// populate the file inventory. Config/markup that commonly ships with code is
// included so an existing project of any stack is recognized.
const SOURCE_EXT = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".rs", ".go", ".py", ".rb",
  ".java", ".kt", ".swift", ".scala", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".cs", ".php", ".dart", ".ex", ".exs", ".sql", ".prisma", ".proto",
  ".vue", ".svelte", ".graphql", ".sh",
]);

function parseArgs() {
  const args = process.argv.slice(2);
  const parsed = { maxFiles: 2000 };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--manifest-dir": parsed.manifestDir = args[++i]; break;
      case "--project-root": parsed.projectRoot = args[++i]; break;
      case "--output": parsed.output = args[++i]; break;
      case "--max-files": parsed.maxFiles = parseInt(args[++i], 10); break;
      case "--force": parsed.force = true; break;
    }
  }
  return parsed;
}

// Best-effort .gitignore: honor only simple bare directory/file names (no globs,
// no nested paths, no negation). This is a coarse skip-list augmentation — full
// gitignore semantics are intentionally out of scope; the SKIP_DIRS set already
// covers the build/dep dirs that matter most.
function readGitignoreDirs(root) {
  const extra = new Set();
  const gi = path.join(root, ".gitignore");
  if (!fs.existsSync(gi)) return extra;
  for (let line of fs.readFileSync(gi, "utf-8").split("\n")) {
    line = line.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    line = line.replace(/\/+$/, "");
    if (line.includes("/") || line.includes("*") || line.includes("?")) continue;
    extra.add(line);
  }
  return extra;
}

function walk(root, skip, maxFiles) {
  const files = [];
  let truncated = false;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.isDirectory() && !SKIP_DIRS.has(ent.name)) {
        // skip dotdirs (.github excepted is overkill — skip all dotdirs)
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skip.has(ent.name)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        const rel = path.relative(root, full);
        const ext = path.extname(ent.name).toLowerCase();
        if (SOURCE_EXT.has(ext)) {
          if (files.length < maxFiles) files.push(rel);
          else truncated = true;
        }
      }
    }
  }
  files.sort();
  return { files, truncated };
}

function readJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf-8")); } catch { return null; }
}

// Expand a workspace member spec ("crates/*", "packages/app") relative to root
// into concrete existing directories.
function expandGlobDir(root, spec) {
  if (spec.endsWith("/*")) {
    const base = spec.slice(0, -2);
    const baseAbs = path.join(root, base);
    if (!fs.existsSync(baseAbs)) return [];
    return fs.readdirSync(baseAbs, { withFileTypes: true })
      .filter(e => e.isDirectory() && !SKIP_DIRS.has(e.name))
      .map(e => path.posix.join(base, e.name));
  }
  return fs.existsSync(path.join(root, spec)) ? [spec.replace(/\/+$/, "")] : [];
}

// ── Module detection per stack ───────────────────────────────────────────────

function rustModules(root) {
  const cargoToml = path.join(root, "Cargo.toml");
  if (!fs.existsSync(cargoToml)) return null;
  const txt = fs.readFileSync(cargoToml, "utf-8");
  const wsMatch = txt.match(/\[workspace\][\s\S]*?members\s*=\s*\[([\s\S]*?)\]/);
  const memberSpecs = [];
  if (wsMatch) {
    for (const m of wsMatch[1].matchAll(/["']([^"']+)["']/g)) memberSpecs.push(m[1]);
  }
  const dirs = new Set();
  for (const spec of memberSpecs) for (const d of expandGlobDir(root, spec)) dirs.add(d);
  // Single-crate repo: no [workspace] members → the root itself is the crate.
  if (dirs.size === 0) {
    const name = (txt.match(/\[package\][\s\S]*?name\s*=\s*["']([^"']+)["']/) || [])[1];
    if (name) return { system: "rust-workspace", modules: [{ path: ".", name, kind: "rust-crate" }] };
    return null;
  }
  const modules = [];
  for (const d of [...dirs].sort()) {
    const ct = path.join(root, d, "Cargo.toml");
    let name = path.basename(d);
    if (fs.existsSync(ct)) {
      const nm = (fs.readFileSync(ct, "utf-8").match(/\[package\][\s\S]*?name\s*=\s*["']([^"']+)["']/) || [])[1];
      if (nm) name = nm;
    }
    modules.push({ path: d, name, kind: "rust-crate" });
  }
  return { system: "rust-workspace", modules };
}

function jsModules(root) {
  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  const pkg = readJSON(pkgPath) || {};
  let wsSpecs = [];
  if (Array.isArray(pkg.workspaces)) wsSpecs = pkg.workspaces;
  else if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) wsSpecs = pkg.workspaces.packages;
  const dirs = new Set();
  for (const spec of wsSpecs) for (const d of expandGlobDir(root, spec)) dirs.add(d);
  if (dirs.size === 0) {
    const name = pkg.name || path.basename(root);
    return { system: "js-package", modules: [{ path: ".", name, kind: "js-package" }] };
  }
  const modules = [];
  for (const d of [...dirs].sort()) {
    const sub = readJSON(path.join(root, d, "package.json")) || {};
    modules.push({ path: d, name: sub.name || path.basename(d), kind: "js-package" });
  }
  return { system: "js-workspace", modules };
}

function pythonModules(root) {
  // Top-level (depth ≤ 2) directories that are import packages (have __init__.py).
  const modules = [];
  function scan(relDir, depth) {
    if (depth > 2) return;
    const abs = path.join(root, relDir);
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
      const rel = relDir ? path.posix.join(relDir, e.name) : e.name;
      if (fs.existsSync(path.join(root, rel, "__init__.py"))) {
        modules.push({ path: rel, name: e.name, kind: "python-package" });
      } else {
        scan(rel, depth + 1);
      }
    }
  }
  scan("", 1);
  if (modules.length === 0) return null;
  return { system: "python", modules };
}

// Generic fallback: top-level directories that contain source files.
function genericModules(root, files) {
  const tops = new Set();
  for (const f of files) {
    const seg = f.split(/[\\/]/)[0];
    if (seg && !SKIP_DIRS.has(seg)) tops.add(seg);
  }
  const modules = [...tops].sort().map(d => ({ path: d, name: d, kind: "directory" }));
  return { system: modules.length ? "generic" : "none", modules };
}

function main() {
  const args = parseArgs();
  if (!args.manifestDir) {
    console.log("err:usage: node scan-existing-tree.js --manifest-dir <dir> [--project-root <dir>]");
    process.exit(1);
  }
  const manifestDir = path.resolve(args.manifestDir);
  // Default project root: parent of the workspace (manifest-dir is <workspace>/manifest).
  const projectRoot = path.resolve(args.projectRoot || path.join(manifestDir, "..", ".."));
  const outFile = path.resolve(args.output || path.join(manifestDir, "existing-tree.yaml"));

  if (fs.existsSync(outFile) && !args.force) {
    console.log(`ok:existing-tree.yaml already present (use --force to rescan): ${outFile}`);
    return;
  }

  if (!fs.existsSync(projectRoot)) {
    // Nothing to scan — treat as greenfield.
    const doc = { delta_build: false, project_root: projectRoot, module_system: "none", modules: [], top_level_dirs: [], file_count: 0, files: [] };
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, yaml.dump(doc));
    console.log(`ok:greenfield (project root absent) delta_build=false → ${outFile}`);
    return;
  }

  const skip = new Set([...SKIP_DIRS, ...readGitignoreDirs(projectRoot)]);
  const { files, truncated } = walk(projectRoot, skip, args.maxFiles);
  const hasProjectJson = fs.existsSync(path.join(projectRoot, ".hpc", "project.json"));
  const deltaBuild = hasProjectJson || files.length > 0;

  let detected = { system: "none", modules: [] };
  if (deltaBuild) {
    detected =
      rustModules(projectRoot) ||
      jsModules(projectRoot) ||
      pythonModules(projectRoot) ||
      genericModules(projectRoot, files);
  }

  const topLevel = new Set();
  for (const f of files) {
    const seg = f.split(/[\\/]/)[0];
    if (seg) topLevel.add(seg);
  }

  const doc = {
    delta_build: deltaBuild,
    project_root: projectRoot,
    scanned_at_note: "deterministic snapshot — not LLM-generated; rerun with --force",
    module_system: detected.system,
    modules: detected.modules,
    top_level_dirs: [...topLevel].sort(),
    file_count: files.length + (truncated ? args.maxFiles : 0),
    files,
  };
  if (truncated) doc.files_truncated = true;

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, yaml.dump(doc));

  if (!deltaBuild) {
    console.log(`ok:greenfield delta_build=false → ${outFile}`);
  } else {
    console.log(`ok:delta_build=true system=${detected.system} modules=${detected.modules.length} files=${files.length}${truncated ? "+" : ""} → ${outFile}`);
  }
}

main();
