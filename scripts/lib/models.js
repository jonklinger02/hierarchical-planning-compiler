"use strict";
/**
 * models.js — resolve a model token to a concrete model id.
 *
 * The single indirection behind HPC's cheap/capable model strategy. Every
 * model-spawning script passes whatever it received on `--model` (or
 * `--worker-model`, `--validator-model`, …) through `resolveModel()` before
 * spawning `claude`. A token may be:
 *
 *   • a TIER name        — "cheap" | "standard" | "capable" | "frontier"
 *   • an ASSIGNMENT role — "worker", "csuite_council", "acceptance_judge", …
 *                          (resolved to its tier via models.yaml `assignments:`)
 *   • a literal model id — "claude-…" → returned unchanged (back-compat)
 *
 * Config comes from models.yaml at the skill root. If that file is missing or
 * unparseable, the built-in DEFAULTS below apply, so the resolver never throws
 * and a stripped-down checkout still runs.
 */

const fs = require("fs");
const path = require("path");

let yaml = null;
try { yaml = require("js-yaml"); } catch { /* fall back to built-ins */ }

// Built-in fallback identical to the shipped models.yaml, so the resolver is
// self-sufficient if the YAML is absent.
const DEFAULTS = {
  tiers: {
    cheap:    "claude-haiku-4-5-20251001",
    standard: "claude-sonnet-4-6",
    capable:  "claude-opus-4-8",
    frontier: "claude-fable-5",
  },
  assignments: {
    worker: "cheap", worker_promoted: "standard", worker_escalated: "capable",
    schema_validator: "cheap", integration_validator: "standard",
    triage: "standard", patch: "cheap",
    engineer_council: "standard", director_council: "standard",
    csuite_council: "frontier", escalation: "capable",
    corpus_filter: "standard", acceptance_extract: "standard",
    e2e_generate: "standard", e2e_chase_tier1: "standard", e2e_chase_tier2: "capable",
    acceptance_judge: "frontier",
    recovery_director: "standard", recovery_csuite: "capable",
  },
};

let _cache = null;

function findConfigPath() {
  // models.yaml lives at the skill root (one level up from scripts/lib).
  const candidates = [
    process.env.HPC_MODELS_FILE,
    path.resolve(__dirname, "..", "..", "models.yaml"),
    path.resolve(process.cwd(), "models.yaml"),
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

function loadConfig() {
  if (_cache) return _cache;
  let cfg = DEFAULTS;
  const p = yaml && findConfigPath();
  if (p) {
    try {
      const parsed = yaml.load(fs.readFileSync(p, "utf-8"));
      if (parsed && typeof parsed === "object") {
        cfg = {
          tiers: { ...DEFAULTS.tiers, ...(parsed.tiers || {}) },
          assignments: { ...DEFAULTS.assignments, ...(parsed.assignments || {}) },
        };
      }
    } catch { /* keep DEFAULTS */ }
  }
  _cache = cfg;
  return cfg;
}

/**
 * Resolve a token to a concrete model id.
 * @param {string} token  tier name, assignment role, or literal model id
 * @param {string} [fallbackTier]  tier to use when token is empty/unresolvable
 * @returns {string} a concrete model id (never a token)
 */
function resolveModel(token, fallbackTier = "standard") {
  const cfg = loadConfig();
  const t = (token == null ? "" : String(token)).trim();

  // Literal model id — pass through untouched (back-compat with --model claude-…).
  if (/^(?:us\.)?(?:anthropic\.)?claude[-.]/i.test(t)) return t;

  // Assignment role → its tier.
  let tier = t;
  if (Object.prototype.hasOwnProperty.call(cfg.assignments, t)) {
    tier = cfg.assignments[t];
  }

  // Tier → concrete id.
  if (Object.prototype.hasOwnProperty.call(cfg.tiers, tier)) return cfg.tiers[tier];

  // Unknown / empty token → fallback tier (then its built-in default).
  return cfg.tiers[fallbackTier] || DEFAULTS.tiers[fallbackTier] || DEFAULTS.tiers.standard;
}

/** Resolve a bare tier name to an id (throws-free; unknown → standard). */
function tierModel(tier) {
  const cfg = loadConfig();
  return cfg.tiers[tier] || cfg.tiers.standard || DEFAULTS.tiers.standard;
}

/** Test/seam hook: drop the cached config so a new models.yaml is re-read. */
function _resetCache() { _cache = null; }

module.exports = { resolveModel, tierModel, loadConfig, _resetCache, DEFAULTS };
