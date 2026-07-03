# Hierarchical Planning Compiler (HPC)

A [Claude Code](https://claude.com/claude-code) skill that builds a complete product from a PRD — planning, parallel implementation, infrastructure emulation, end-to-end testing, and acceptance judging, all compiled into one manifest-driven pipeline before a single line of code is written.

HPC treats a product build the way a compiler treats a program: it resolves the whole plan — epics, task graph, contracts between tasks — into one frozen manifest, catches structural defects with static gates *before* execution, then fans the work out to parallel `claude` sub-agents that only ever report back `ok` or `err:[description]`. The orchestrator never has to read a sub-agent's full output, which keeps the pipeline's own context small no matter how large the build is.

## How it works

| Phase | What happens |
|---|---|
| **1 — Plan** | Input ingestion → C-Suite council (epics, tech stack) → Director councils (task groups, contracts) → contract reconciliation → Engineer councils (atomic tasks) → validation Gates 1–5 → freeze |
| **2 — Execute** | Tasks run in parallel through a DAG-aware task store, respecting `depends_on` and contract boundaries |
| **3 — Verify** | Static verification → triage → patch loop, deterministic checks before any LLM triage round |
| **4 — Validate** | Infrastructure emulators + application startup + generated Playwright E2E suite + screenshots |
| **5 — Accept** | One judge model per acceptance criterion, scored against the running application |
| **R — Recover** | A 5-tier autonomous recovery ladder (triage → Director → C-Suite → spec re-read → halt), guarded against infinite loops and runaway budget |

A live dashboard (`scripts/dashboard.js`) serves build progress at `http://localhost:3030` from the moment the workspace is created, so you can watch the pipeline work in real time.

## Model tiers

Every model-spawning call — worker, council, validator, judge — resolves through a central registry (`models.yaml`) instead of hardcoded model ids, so you can repoint the whole pipeline's cost/capability profile by editing one file:

| Tier | Typical use |
|---|---|
| `cheap` | High-volume mechanical work with a tight spec and a deterministic check downstream — parallel workers, per-file schema validation, patch application |
| `standard` | The workhorse — most councils, triage, contract validation, document and test generation |
| `capable` | Cross-cutting judgment where a wrong call is expensive to unwind — escalations, deeper E2E repair, top-tier recovery |
| `frontier` | The highest-leverage correctness gates — the C-Suite plan the whole build inherits, and the acceptance verdict that decides ship / no-ship |

```yaml
# models.yaml
tiers:
  frontier: claude-opus-4-8        # e.g. move the C-Suite plan + acceptance judge to Opus
assignments:
  engineer_council: capable        # promote engineer councils for a harder build
```

No other file needs to change — every script resolves tier and role tokens through `scripts/lib/models.js`.

## Quick start

**Prerequisites:** Node.js, and (inside Claude Code) nothing else — sub-agents authenticate through the native `claude` CLI. Running standalone outside Claude Code requires `ANTHROPIC_API_KEY`. Depending on what you're building, you may also want `playwright` (E2E), `docker` (Postgres/Redis/MySQL/MinIO emulation), or `firebase-tools` (Firebase projects).

**Install as a Claude Code skill:**

```bash
git clone https://github.com/jonklinger02/hierarchical-planning-compiler.git
cd hierarchical-planning-compiler
npm install

# project-scoped — available while working in one project:
mkdir -p /path/to/your/project/.claude/skills
cp -r . /path/to/your/project/.claude/skills/hpc-tiered

# or user-scoped — available in every project:
cp -r . ~/.claude/skills/hpc-tiered
```

Then, in Claude Code, just describe what you want built: *"build this app"*, *"implement this PRD"*, *"build with HPC"*. Claude Code matches the skill's description automatically; you can also invoke it explicitly by name. Drop your PRD (and optionally a SPEC, DESIGN, and/or TESTING doc) wherever you're prompting from — HPC copies them into its workspace at the start of the run.

## Repo layout

- **`SKILL.md`** — the executable playbook. This is the primary "source" of the skill: an orchestrating agent reads it and runs the numbered steps across Phases 1–5 and Recovery.
- **`scripts/`** — deterministic Node.js (CommonJS) tooling the playbook invokes: manifest validation gates, the task store/executor, contract checks, emulator startup, E2E generation, acceptance running, and more. Colocated `*.test.js` files cover each one.
- **`models.yaml`** + **`scripts/lib/models.js`** — the model-tier registry described above.
- **`references/`** — protocol docs the orchestrator reads before acting: manifest schema, council protocols, personas, acceptance protocol, run config, and per-framework structure profiles (Next.js, Express, Fastify, Vite/React, Vue, Go, Rust, Python).

## Testing

```bash
scripts/run-tests.sh                                          # everything
node --test scripts/manifest-validate.test.js                 # one file
node --test --test-name-pattern "gate 5" scripts/manifest-validate.test.js  # one test
```

No build or lint step — plain `node:test`, zero test-framework dependencies.

## License

MIT — see [LICENSE](LICENSE).
