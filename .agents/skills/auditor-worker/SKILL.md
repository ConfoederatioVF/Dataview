---
name: auditor-worker
description: >-
  Adversarial auditor-worker steering architecture for encoding verified facts from knowledge bases, primary literature, or archival records. Activates automatically whenever fact extraction, structured encoding, or multi-batch compilation risks hallucination, uniform placeholder stamping, anachronisms, or self-grading, or when triggered by /auditor-worker.
---

# Auditor-Worker Steering Architecture (`/auditor-worker`)

This skill enforces strict separation of powers, blind adversarial auditing, deterministic mechanical pre-audits, and cryptographically bound sign-off when encoding facts from knowledge bases, corpora, or primary literature.

## When to Activate

Activate this workflow whenever a task encodes factual records from primary sources or reference corpora and requires high precision:
- Multi-entry gazetteers, historical statistics, bibliographical metadata, or institutional taxonomies.
- Tasks where an unguarded LLM might fabricate citations, stamp uniform placeholder values (`100`, `"unknown"`, identical fallback text), or rubber-stamp its own edits.

Notice that this skill is **model-invocable** (`disable-model-invocation` is intentionally omitted) as well as slash-invocable via `/auditor-worker`.

---

## Two Operating Modes

### Mode A: Lightweight Subagent Mode
Use for bounded, single-session or small-batch knowledge-base encoding tasks (`<= 24` parallel batches):
1. Spawn a **Worker subagent** (`define_subagent` with `EnableWriteTools: true`) explicitly scoped to its target output batch directory, or `invoke_subagent` with no shell execution where possible.
2. Run a deterministic mechanical pre-audit script (checking key conservation, schema validity, null/unattested provenance, and uniform-value variance) **before** spending blind auditor tokens.
3. Spawn a fresh, strictly **read-only Blind Auditor subagent** (`EnableWriteTools: false`, zero hints about prior fixes) receiving only the source/rendered verification artefacts and [`references/rubric_and_schemas.md`](references/rubric_and_schemas.md).
4. Record consumed auditor `conversationId`s and fail-only directives back to the worker on rejection. Escalate at round `>= 3`.

### Mode B: Hook-Hardened Campaign Mode
Use for multi-unit, multi-round campaigns requiring OS/harness enforcement via `.agents/hooks.json`:
- **Lock-File State Machine:** Managed via [`scripts/steering_controller.js`](scripts/steering_controller.js) inside an explicit `--state-dir`.
- **PreToolUse Permission Boundary:** Enforced via [`scripts/generic_perm_guard.js`](scripts/generic_perm_guard.js) using both role tags (`[AW_WORKER_NO_EXEC]`, `[AW_WORKER_SCOPED_EXEC]`, `[AW_AUDITOR_READONLY]`, `[AW_AUDITOR_EXEC]`) and lock-file `conversationId` bindings.
- **Stop-Hook Persistence:** Enforced via [`scripts/generic_stop_hook.js`](scripts/generic_stop_hook.js), supporting `waiting_for_subagents: true` (for reactive wakeup) and terminal-reason passthrough.
- **Token-Gated SHA-256 Sign-Off:** Enforced via [`scripts/validate_signoff_gate.js`](scripts/validate_signoff_gate.js), verifying single-use auditor retirement, anti-skimming recall (`>= 85%`) or item-specific justifications (`>= 45` chars), optional Layer-4 Red-Team alignment, and `AW_STEERING_GATE_TOKEN=AUTHORIZED_GATE_WRITE`.
- Global subagent concurrency MUST respect `n <= 24`.

---

## Non-Negotiable Separation of Powers

1. **`KB_NO_EXEC` Worker (Default for Fact Encoding):**
   - Role tag `[AW_WORKER_NO_EXEC]`.
   - Permitted tools: `read_file`, `write_file`, `edit_file`, `search_web`, `send_message`, `update_focus`, `update_steps`, `exit_plan_mode`, `finish`.
   - **Zero shell execution (`run_command` denied):** Prevents workers from writing heuristic backfill scripts or programmatic placeholder generators.
   - Writes scoped strictly to `--write-root`.
2. **`SCOPED_EXEC` Worker (Optional for Code/Data-Pipeline Builds):**
   - Role tag `[AW_WORKER_SCOPED_EXEC]`.
   - May run project build/check commands (`run_command`), but hard-denied from mutating `.agents/hooks*`, lock files, `auditor_history.jsonl`, `auditor_signoff.json`, or invoking privileged controller flags (`--approve-unit`, `--reject-unit`, `--bind-auditor`, `--init-master`, `--init-unit`, `--set-waiting`, `--lift-master-hook`).
3. **Blind Read-Only Auditor:**
   - Role tag `[AW_AUDITOR_READONLY]` (or `[AW_AUDITOR_EXEC]` when read-only verification commands are explicitly needed).
   - Hard-denied `write_file` and `edit_file` plus shell write bypasses (`>`, `Set-Content`, `Out-File`, `Add-Content`, `Remove-Item`, `Move-Item`, `Copy-Item`, `rm`, `mv`, `cp`, `python -c`, `node -e`).
   - **Single-use session invariant:** Once an auditor evaluates a unit in a round, its `conversationId` is appended to `auditor_history.jsonl` and MUST NEVER be reused.
   - **Zero contamination:** Never feed prior fix descriptions or worker rationalisations to the blind auditor.
4. **Optional Layer-4 Red-Team Steerer:**
   - Fresh, distinct higher-tier session checking cross-batch coherence after all unit auditors pass.

---

## Knowledge-Base Fact-Encoding Laws

1. **Two-Tier Partitioning:** Route ambiguous, interpretive, or unstructured textual facts to `KB_NO_EXEC` LLM batches; route bulk deterministic tabular lookups/joins to idempotent ETL scripts.
2. **1-to-1 Key Conservation:** Every worker batch output must conserve input record keys (`MISSING_KEY` and `EXTRA_KEY` are blocking mechanical failures). Keep batch payloads compact to minimise token waste.
3. **Mechanical Pre-Audit First:** Always verify JSON syntax, key conservation, type bounds, duplicate entities, and placeholder uniformity programmatically *before* launching blind auditors.
4. **Anti-Fabrication Over False Precision:** When primary evidence does not establish a quantitative field or date, record explicit `null` or `"unattested"` alongside a concrete `evidence_basis` (citation, primary archive, or explicit gap note). Never invent exact figures, extrapolate unverified series, or stamp uniform placeholder distributions (`PLACEHOLDER_OR_UNIFORM`).
5. **Anti-Skimming Gate:** Blind auditors must transcribe/verify `>= 85%` of items against a hidden ground-truth sidecar manifest (when present) OR supply distinct item-specific justifications of `>= 45` characters (`SKIM_REJECTED`).
6. **Anti-Oscillation & Round `>= 3` Escalation:** On rejection (`--reject-unit`), re-prompt workers ONLY on failing items (`PRIOR AUDIT DIRECTIVE` persisted in lock findings so subsequent auditors see what failed previously without reading worker excuses). If `round >= 3`, flag `escalate: true` for Coordinator intervention or in-place model upgrade.
7. **No Regular Geometric Shapes or Synthetic Spatial Heuristics (`SC-31`):** Never use rectangular bounding boxes, circles, annuli, radial cutoffs, Voronoi/Thiessen polygons, regular lattices, or any shape unaligned with contemporaneous historical or biophysical reality for spatial selection, clipping, culling, filtering, or automated batching. Enforced by `.agents/hooks/no_geometric_clipping_guard.js` and `generic_perm_guard.js`.

---

## Campaign Execution Step-by-Step

1. **Prepare State Directory & Locks (`steering_controller.js`):**
   - `--init-master --state-dir=<dir> --conv-id=<coordinator_id> --units=<u1,u2,...>`
   - `--init-unit --state-dir=<dir> --unit=<u1> --worker-id=<w1> --profile=KB_NO_EXEC --write-root=<batch_dir>`
2. **Dispatch Worker Batch & Await Reactively:**
   - Before ending your turn to wait for background subagents, run `--set-waiting --value=true`. Reset `--value=false` when notified.
3. **Run Deterministic Mechanical Pre-Audit:**
   - Verify key conservation, schema, and zero `PLACEHOLDER_OR_UNIFORM` signatures.
4. **Submit Unit & Bind Fresh Blind Auditor:**
   - `--submit-unit --unit=<u1>`
   - Spawn fresh auditor (`[AW_AUDITOR_READONLY]`), then `--bind-auditor --unit=<u1> --auditor-id=<a1>`.
   - If defective (`approved: false` or `defects_found > 0`), call `--reject-unit --unit=<u1> --auditor-id=<a1> --findings="..."`, retire `<a1>`, re-prompt worker cleanly with failing items + directive, and advance to `round + 1`.
   - If approved, call `--approve-unit --unit=<u1> --auditor-id=<a1>`.
5. **Certify Sign-Off & Lift Master Hook:**
   - Execute [`scripts/validate_signoff_gate.js`](scripts/validate_signoff_gate.js) against receipt JSONs and target artefact paths to emit signed `auditor_signoff.json`.
   - Call `--lift-master-hook` once all units reach `APPROVED`.

See [`references/rubric_and_schemas.md`](references/rubric_and_schemas.md) for full JSON schemas and failure codes, and [`references/separation_and_hooks.md`](references/separation_and_hooks.md) for `.agents/hooks.json` wiring.
