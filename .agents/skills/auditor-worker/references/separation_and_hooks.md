# Separation of Powers & Hook Wiring Guide (`/auditor-worker`)

## 1. Role-to-Tool Matrix

| Role / Profile | Role Tag | `read_file` / `search_web` | `write_file` / `edit_file` | `run_command` | Privileged Controller Flags & Sign-Off Write |
|---|---|---|---|---|---|
| **Coordinator** | *(none)* | Yes | Yes | Yes | Yes (except direct `auditor_signoff.json` edits) |
| **`KB_NO_EXEC` Worker** | `[AW_WORKER_NO_EXEC]` | Yes | Scoped to `write_root` only | **DENIED** | **DENIED** |
| **`SCOPED_EXEC` Worker** | `[AW_WORKER_SCOPED_EXEC]` | Yes | Blocked on `.agents/hooks*`, `*.lock.json`, `auditor_*` | Allowed except controller/lock/signoff targets | **DENIED** |
| **`AUDITOR_READONLY`** | `[AW_AUDITOR_READONLY]` | Yes | **DENIED** | Allowed only for benign read inspection; shell writes blocked | Cannot self-write signoff ledger directly |
| **`AUDITOR_EXEC`** | `[AW_AUDITOR_EXEC]` | Yes | **DENIED** | Allowed for read-only verification scripts; shell writes to hooks/locks/signoffs blocked | Cannot self-write signoff ledger directly |
| **Layer-4 Red-Team** | `[AW_AUDITOR_READONLY]` | Yes | **DENIED** | Same as Blind Auditor | Verifies cross-batch coherence only |

---

## 2. Anti-Gaming Invariants

1. **Three-Layer Identity Binding:** `generic_perm_guard.js` classifies callers using:
   - Role tag in `lastUserInput` (`[AW_WORKER_NO_EXEC]`, etc.),
   - Active `<unit>.lock.json` `worker_id` / `auditor_id` matching `payload.conversationId`,
   - Initial `16 KB` of `payload.transcriptPath` (survives multi-turn conversations where later user messages lack the tag).
2. **Shell Write-Bypass Blocking:** Read-only auditors invoking `run_command` are blocked from shell redirection (`>`), `Set-Content`, `Out-File`, `Add-Content`, `Remove-Item`, `Move-Item`, `Copy-Item`, `rm`, `mv`, `cp`, `tee`, `sed -i`, `python -c`, and `node -e`.
3. **Single-Use Auditor Retirement:** Both `steering_controller.js` (`--approve-unit`, `--reject-unit`) and `validate_signoff_gate.js` append consumed `conversationId` values to `auditor_history.jsonl` and reject any attempt to reuse them.
4. **Cryptographic Sign-Off Protection:** No agent (not even the Coordinator) can directly `write_file` or `edit_file` `<state_dir>/auditor_signoff.json`; only `validate_signoff_gate.js` may write it once `validateAndSign()` verifies zero defects, recall `>= 85%`, and fresh auditor IDs.
5. **No Geometric Clipping Enforcement:** Both `.agents/hooks/no_geometric_clipping_guard.js` and `generic_perm_guard.js` deny `write_file`/`edit_file` scripts performing spatial clipping, culling, or filtering with bboxes, rectangles, circles, radial cutoffs, Voronoi/Thiessen polygons, or regular grids (`SC-31`).

---

## 3. Campaign `.agents/hooks.json` Configuration Snippet

When running a formal Hook-Hardened Campaign under Mode B, add an enabled campaign block to `.agents/hooks.json` pointing to a dedicated `--state-dir` (for example via `AW_STATE_DIR` or wrapper flags), and disable/remove the campaign block once `--lift-master-hook` completes:

```json
{
  "auditor-worker-campaign": {
    "enabled": true,
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "node ./.agents/skills/auditor-worker/scripts/generic_perm_guard.js --state-dir=tests/kb_campaign_state",
            "timeout": 10
          }
        ]
      }
    ],
    "Stop": [
      {
        "type": "command",
        "command": "node ./.agents/skills/auditor-worker/scripts/generic_stop_hook.js --state-dir=tests/kb_campaign_state",
        "timeout": 15
      }
    ]
  }
}
```
