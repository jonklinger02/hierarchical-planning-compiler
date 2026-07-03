# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

This directory is a **Claude Code skill**, not an application. It is the tiered-model variant of the Hierarchical Planning Compiler (HPC): a manifest-driven orchestration system that builds complete products from a PRD via councils of `claude` sub-agents, parallel workers, validation gates, and runtime verification.

- `SKILL.md` — the executable playbook. An orchestrating agent reads it and runs the numbered steps (Phases 1–5 + Recovery). It is the primary "source code" of the skill; script behavior and SKILL.md instructions must stay in sync.
- `scripts/` — deterministic Node.js (CommonJS) tooling the playbook invokes. Only dependency: `js-yaml`.
- `models.yaml` + `scripts/lib/models.js` — the model-tier registry that drives cost/capability routing across the pipeline.
- `references/` — protocol docs the orchestrator is told to read before acting (`manifest-schema.md`, `council-protocols.md`, `personas.md`, `acceptance-protocol.md`, `run-config.md`, `structure-profiles/*.json`).
- `hpc-workspace/` — per-build scratch created at the *invocation* site, never part of this repo.

## Testing

No build or lint step. Tests use `node:test`, colocated as `scripts/*.test.js`:

```bash
scripts/run-tests.sh                        # all test files, exits non-zero on any failure
node --test scripts/manifest-validate.test.js   # single file
node --test --test-name-pattern "gate 5" scripts/manifest-validate.test.js  # single test
```

Gotcha: `scripts/models.test.js` pins the exact tier ids and role assignments in `models.yaml`. Re-pointing the registry (which SKILL.md advertises as a supported one-line operation) breaks it — update the test alongside any intentional `models.yaml` change.

## Architecture

### Model tier registry (the core of this variant)

Every model-spawning script resolves its `--model`/`--worker-model`/`--judge-model`/… flag through `scripts/lib/models.js#resolveModel(token)`. A token may be a **tier** (`cheap`/`standard`/`capable`/`frontier`), a **role** (`worker`, `csuite_council`, `acceptance_judge`, …, mapped to a tier via `models.yaml` `assignments:`), or a **literal `claude-…` id** (passed through for back-compat). `models.yaml` is the single place to re-point models; `models.js` carries built-in defaults so a checkout without the YAML still runs.

### Orchestration pipeline

Phase 1 (planning) compiles a fully-resolved manifest before any code is written: input ingestion → C-Suite council (epics, tech_stack) → serial Director councils (task groups, contracts) → contract reconciliation → parallel Engineer councils (atomic tasks) → validation Gates 1–5 → freeze. Phase 2 executes tasks in parallel via `execute.js` against a DAG-aware task store (`task-store.js`, `store/state.json`). Phase 3 is static verify → triage → patch loop; Phase 4 is emulators + app start + Playwright E2E; Phase 5 is per-criterion acceptance judging. Phase R is the 5-tier autonomous recovery ladder (triage → Director → C-Suite → spec re-read → halt) guarded by `loop-detector.js` and `budget-tracker.js`.

### Key invariants (violating these is a bug, not a style choice)

- **ok/err protocol**: every sub-agent (`subagent.js` spawns `claude -p`) writes its output to disk and prints only `ok` or `err:[description]`. The orchestrator never ingests full sub-agent output into context.
- **Contracts are binding**: every contract needs a structured `surface:` block that agrees with its `definition:`. Gate 2 rejects surface-less contracts; Gate 3 enforces declaration-level producer/consumer symbol symmetry; runtime symmetry is checked *deferred* at task-completion join points — never fail a task because its counterpart isn't COMPLETE yet (premature symmetry failure is an orchestrator bug).
- **Deterministic before LLM**: mechanical checks/fixes (`producer-symbol-check.js`, `import-graph-check.js`, `tsc-suggest-fix.js`, `edit-ops.js`, `scan-existing-tree.js`) run before spending an LLM triage round, and never guess — ambiguous cases are reported and skipped, not silently capped.
- **Delta builds**: `scan-existing-tree.js` (Step 1d) + Gate 5 pin planned file paths to real modules of an existing codebase; all delta machinery is an automatic no-op on greenfield (`delta_build: false`).
- The gate matrix lives in `manifest-validate.js` (`--gate 1..5`): 1 = requirement coverage, 2 = contracts/ownership, 3 = task/symbol symmetry, 4 = framework layout profile, 5 = delta placement.
