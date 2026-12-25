# Rubric, Failure Codes & JSON Schemas (`/auditor-worker`)

## 1. Four-Axis Verification Rubric

| Axis | Weight | Focus |
|---|---|---|
| **1. Structural & Key Integrity** | Gate (Hard) | Strict 1-to-1 key conservation between input chunk and encoded output; valid UTF-8 JSON/JSON5; required fields present. |
| **2. Epistemic Grounding & Anti-Fabrication** | High | Every quantitative or categorical claim carries a verifiable `evidence_basis` (primary archival source, named scholarship, or explicit `"unattested"`/`null`). Reject ungrounded extrapolation or uniform placeholder values. |
| **3. Domain Plausibility & Temporal Consistency** | High | Values respect physical, geographical, chronological, and historical constraints; zero anachronisms or out-of-range spikes. |
| **4. Cross-Batch Coherence & Hygiene** | Medium | Zero cross-batch entity duplication, uniform nomenclature/transliteration, zero orphan files or lock tampering. |

---

## 2. Canonical Failure Codes

| Code | Owner | Meaning |
|---|---|---|
| `MISSING_KEY` | Mechanical / Auditor | Input record key omitted from worker output. |
| `EXTRA_KEY` | Mechanical / Auditor | Unrequested or hallucinated key inserted into worker output. |
| `PLACEHOLDER_OR_UNIFORM` | Mechanical / Auditor | Repeated identical fallback values, suspicious flat tiers, or dummy text across unrelated items. |
| `UNSUPPORTED_CLAIM` | Auditor | Specific fact, number, or attribution lacks valid `evidence_basis` or contradicts cited source. |
| `ANACHRONISM` | Auditor | Term, border, institution, or statistic attributed outside its attested historical interval. |
| `RANGE_IMPLAUSIBLE` | Mechanical / Auditor | Numeric magnitude violates domain bounds or internal consistency constraints. |
| `ENTITY_DUPLICATE` | Mechanical / Auditor | Duplicate canonical entity encoded under conflicting keys or coordinates. |
| `HYGIENE_DEFECT` | Mechanical / Hook | Malformed file, unapproved path write, leaked staging residue, or broken reference. |
| `GEOMETRIC_CLIPPING` | Mechanical / Hook | Spatial selection, clipping, or culling via regular geometric shapes or synthetic heuristics (bboxes, rectangles, circles, radial cutoffs, Voronoi/Thiessen, regular lattices) unaligned with historical reality. |
| `SKIM_REJECTED` | Sign-Off Gate | Auditor receipt transcribed `< 85%` of ground-truth items or submitted short/duplicate item justifications (`< 45` chars). |

---

## 3. JSON Schemas

### 3.1 Unit Lock File (`<state_dir>/<unit_id>.lock.json`)
```json
{
  "active": true,
  "auditor_id": "PENDING_AUDITOR",
  "escalate": false,
  "findings": [],
  "prior_audit_directive": "",
  "profile": "KB_NO_EXEC",
  "round": 1,
  "state": "WORKER_DRAFTING",
  "unit": "batch_01",
  "updated_utc": "2026-12-08T06:00:00.000Z",
  "worker_id": "conv-worker-01",
  "write_root": "f:/active projects/project 1509 - svea/tests/kb_batches/batch_01/"
}
```

### 3.2 Blind Auditor Receipt (`batch_<unit>_receipt.json`)
Either supply `transcribed_items` (when verifying against a sidecar ground-truth key list `ground_truth_keys`) or `item_audits` with `>= 45`-char item-specific `justification` strings:

```json
{
  "approved": true,
  "conversationId": "conv-auditor-991a",
  "defects_found": 0,
  "findings": [],
  "model": "pro",
  "round": 1,
  "unit_id": "batch_01",
  "transcribed_items": [
    { "key": "rec_001", "status": "ok" },
    { "key": "rec_002", "status": "ok" }
  ],
  "item_audits": [
    {
      "key": "rec_001",
      "verdict": "ok",
      "justification": "Matches primary parish register total of 1.420 inhabitants in 1785 with explicit folio citation."
    }
  ]
}
```

### 3.3 Red-Team Receipt (`redteam_receipt.json`, Optional Layer 4)
```json
{
  "aligned": true,
  "conversationId": "conv-redteam-772b",
  "findings": [],
  "model": "pro",
  "summary": "Cross-batch boundaries, units, and provenance citations verified with zero systemic anomalies."
}
```

### 3.4 Signed Sign-Off Ledger (`<state_dir>/auditor_signoff.json`)
Written exclusively by [`scripts/validate_signoff_gate.js`](../scripts/validate_signoff_gate.js) while `AW_STEERING_GATE_TOKEN=AUTHORIZED_GATE_WRITE`:

```json
{
  "approved": true,
  "artifact_sha256": "e3b0c44298fc1c149afbf4c8996fb924...",
  "consumed_auditors": [
    {
      "conversationId": "conv-auditor-991a",
      "recall": 1.0,
      "unit_id": "batch_01"
    }
  ],
  "defects_found": 0,
  "redteam_auditor": "conv-redteam-772b",
  "signed_utc": "2026-12-08T06:15:00.000Z"
}
```
