//Import modules
let crypto = require("node:crypto");
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let DEFAULT_MIN_NOTE_CHARS = 45;
  let DEFAULT_MIN_RECALL = 0.85;

  let validate_signoff_gate = {
    /**
     * Appends consumed auditor and red-team IDs into auditor_history.jsonl.
     * @alias validate_signoff_gate.appendConsumedIds
     *
     * @param {string} arg0_history_path
     * @param {Array<Object>} arg1_entries
     */
    appendConsumedIds (arg0_history_path, arg1_entries) {
      //Convert from parameters
      let history_path = String(arg0_history_path || "");
      let entries = Array.isArray(arg1_entries) ? arg1_entries : [];

      //Guard clauses
      if (!history_path || entries.length === 0) return;

      //Declare local instance variables
      let existing = this.loadRetiredIds(history_path);
      let out_lines = [];

      //Function body
      fs.mkdirSync(path.dirname(history_path), { recursive: true });
      for (let i = 0; i < entries.length; i++) {
        let entry = entries[i];
        if (!entry || !entry.conversationId || existing.has(entry.conversationId)) continue;
        existing.add(entry.conversationId);
        out_lines.push(JSON.stringify({
          conversationId: entry.conversationId,
          recorded_utc: new Date().toISOString(),
          role: entry.role || "auditor",
          status: entry.status || "SIGNED_OFF",
          unit_id: entry.unit_id || ""
        }));
      }
      if (out_lines.length > 0) {
        fs.appendFileSync(history_path, out_lines.join("\n") + "\n", "utf8");
      }
    },

    /**
     * Computes a deterministic SHA-256 digest over a sorted list of artefact files.
     * @alias validate_signoff_gate.computeArtifactsSha256
     *
     * @param {Array<string>} arg0_artifact_paths
     *
     * @returns {string}
     */
    computeArtifactsSha256 (arg0_artifact_paths) {
      //Convert from parameters
      let artifact_paths = Array.isArray(arg0_artifact_paths) ? arg0_artifact_paths.slice() : [];

      //Declare local instance variables
      let hash = crypto.createHash("sha256");

      //Function body
      artifact_paths.sort();
      for (let i = 0; i < artifact_paths.length; i++) {
        let fp = String(artifact_paths[i] || "");
        if (!fp || !fs.existsSync(fp)) continue;
        hash.update(path.basename(fp) + "\0");
        hash.update(fs.readFileSync(fp));
        hash.update("\0");
      }

      //Return statement
      return hash.digest("hex");
    },

    /**
     * Executes CLI mode for validate_signoff_gate.js.
     * @alias validate_signoff_gate.handleCli
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {number}
     */
    handleCli (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let flags = {};

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let token = String(argv[i] || "");
        if (!token.startsWith("--")) continue;
        let eq_idx = token.indexOf("=");
        if (eq_idx !== -1) flags[token.slice(2, eq_idx)] = token.slice(eq_idx + 1);
      }

      let state_dir = String(flags["state-dir"] || process.env.AW_STATE_DIR || "");
      let receipt_paths = String(flags.receipts || "").split(",").map(function (arg0_s) {
        return arg0_s.trim();
      }).filter(Boolean);
      let artifact_paths = String(flags.artifacts || "").split(",").map(function (arg0_s) {
        return arg0_s.trim();
      }).filter(Boolean);

      let result = this.validateAndSign({
        artifact_paths: artifact_paths,
        min_note_chars: flags["min-note-chars"],
        min_recall: flags["min-recall"],
        receipt_paths: receipt_paths,
        redteam_receipt_path: flags.redteam || "",
        state_dir: state_dir
      });

      process.stdout.write(JSON.stringify(result, null, 2) + "\n");

      //Return statement
      return (result.passed) ? 0 : 1;
    },

    /**
     * Loads previously retired auditor conversationIds from auditor_history.jsonl.
     * @alias validate_signoff_gate.loadRetiredIds
     *
     * @param {string} arg0_history_path
     *
     * @returns {Set<string>}
     */
    loadRetiredIds (arg0_history_path) {
      //Convert from parameters
      let history_path = String(arg0_history_path || "");

      //Declare local instance variables
      let retired = new Set();

      //Guard clauses
      if (!history_path || !fs.existsSync(history_path)) return retired;

      //Function body
      let lines = fs.readFileSync(history_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let trimmed = lines[i].trim();
        if (!trimmed) continue;
        try {
          let rec = JSON.parse(trimmed);
          if (rec && rec.conversationId) retired.add(String(rec.conversationId));
        } catch (e) {
          //Ignore corrupt line
        }
      }

      //Return statement
      return retired;
    },

    /**
     * Normalises an identifier key for recall comparison.
     * @alias validate_signoff_gate.normaliseKey
     *
     * @param {string} arg0_key
     *
     * @returns {string}
     */
    normaliseKey (arg0_key) {
      //Return statement
      return String(arg0_key || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    },

    /**
     * Validates auditor/red-team receipts against anti-skim & single-use rules, then atomically writes auditor_signoff.json.
     * @alias validate_signoff_gate.validateAndSign
     *
     * @param {Object} arg0_options
     *  @param {Array<string>} [arg0_options.artifact_paths]
     *  @param {Array<string>} [arg0_options.ground_truth_keys]
     *  @param {string} [arg0_options.history_path]
     *  @param {number} [arg0_options.min_note_chars=45]
     *  @param {number} [arg0_options.min_recall=0.85]
     *  @param {Array<string>} arg0_options.receipt_paths
     *  @param {string} [arg0_options.redteam_receipt_path]
     *  @param {string} [arg0_options.signoff_path]
     *  @param {string} arg0_options.state_dir
     *
     * @returns {{ errors: Array<string>, passed: boolean, signoff?: Object }}
     */
    validateAndSign (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let artifact_paths = Array.isArray(options.artifact_paths) ? options.artifact_paths : [];
      let consumed_entries = [];
      let errors = [];
      let ground_truth_keys = Array.isArray(options.ground_truth_keys) ? options.ground_truth_keys : null;
      let min_note_chars = Number(options.min_note_chars || DEFAULT_MIN_NOTE_CHARS);
      let min_recall = Number(options.min_recall || DEFAULT_MIN_RECALL);
      let receipt_paths = Array.isArray(options.receipt_paths) ? options.receipt_paths : [];
      let redteam_cid = "";
      let redteam_path = String(options.redteam_receipt_path || "");
      let seen_auditors = new Set();
      let state_dir = String(options.state_dir || "");
      let history_path = String(options.history_path || (state_dir ? path.join(state_dir, "auditor_history.jsonl") : ""));
      let signoff_path = String(options.signoff_path || (state_dir ? path.join(state_dir, "auditor_signoff.json") : ""));
      let retired_ids = this.loadRetiredIds(history_path);

      //Guard clauses
      if (!state_dir && !signoff_path) {
        return { passed: false, errors: ["state_dir or signoff_path is required."] };
      }
      if (receipt_paths.length === 0) {
        return { passed: false, errors: ["At least one auditor receipt path is required."] };
      }

      //Function body
      for (let i = 0; i < receipt_paths.length; i++) {
        let rp = String(receipt_paths[i] || "");
        if (!rp || !fs.existsSync(rp)) {
          errors.push(`Missing receipt file: ${rp}`);
          continue;
        }
        let receipt = null;
        try {
          receipt = JSON.parse(fs.readFileSync(rp, "utf8"));
        } catch (e) {
          errors.push(`Invalid JSON in receipt: ${rp}`);
          continue;
        }
        let cid = String(receipt.conversationId || "").trim();
        let unit_id = String(receipt.unit_id || path.basename(rp, ".json"));
        if (!cid) {
          errors.push(`Receipt missing conversationId: ${rp}`);
        } else {
          if (retired_ids.has(cid)) errors.push(`Single-use violation: retired auditor conversationId '${cid}' in ${rp}`);
          if (seen_auditors.has(cid)) errors.push(`Duplicate auditor conversationId '${cid}' across signoff batch`);
          seen_auditors.add(cid);
        }
        if (receipt.approved !== true) {
          errors.push(`Receipt ${rp} not approved`);
        }
        if (Number(receipt.defects_found || 0) !== 0) {
          errors.push(`Receipt ${rp} has ${receipt.defects_found} defect(s)`);
        }

        let recall_val = null;
        if (ground_truth_keys && ground_truth_keys.length > 0) {
          let trans = Array.isArray(receipt.transcribed_items) ? receipt.transcribed_items : [];
          let trans_set = new Set(trans.map(function (arg0_item) {
            let key_val = (typeof arg0_item === "string") ? arg0_item : (arg0_item && (arg0_item.key || arg0_item.label || arg0_item.id));
            return validate_signoff_gate.normaliseKey(key_val);
          }).filter(Boolean));
          let matched = 0;
          for (let x = 0; x < ground_truth_keys.length; x++) {
            if (trans_set.has(this.normaliseKey(ground_truth_keys[x]))) matched++;
          }
          recall_val = matched/ground_truth_keys.length;
          if (recall_val < min_recall) {
            errors.push(`SKIM_REJECTED on ${unit_id}: recall=${(recall_val*100).toFixed(1)}% < ${(min_recall*100).toFixed(0)}%`);
          }
        } else {
          let audits = Array.isArray(receipt.item_audits) ? receipt.item_audits : [];
          if (audits.length === 0) {
            errors.push(`SKIM_REJECTED on ${unit_id}: item_audits is empty and no ground_truth_keys sidecar supplied`);
          } else {
            let note_set = new Set();
            for (let x = 0; x < audits.length; x++) {
              let note = String((audits[x] && audits[x].justification) || "").trim();
              if (note.length < min_note_chars) {
                errors.push(`SKIM_REJECTED on ${unit_id}: item_audits[${x}] justification < ${min_note_chars} chars`);
                break;
              }
              note_set.add(note);
            }
            if (audits.length >= 3 && note_set.size === 1) {
              errors.push(`SKIM_REJECTED on ${unit_id}: uniform identical justification stamped across all ${audits.length} items`);
            }
          }
        }

        consumed_entries.push({
          conversationId: cid,
          recall: (recall_val !== null) ? Number(recall_val.toFixed(4)) : null,
          role: "auditor",
          status: "SIGNED_OFF",
          unit_id: unit_id
        });
      }

      if (redteam_path) {
        if (!fs.existsSync(redteam_path)) {
          errors.push(`Missing red-team receipt: ${redteam_path}`);
        } else {
          try {
            let rt = JSON.parse(fs.readFileSync(redteam_path, "utf8"));
            redteam_cid = String(rt.conversationId || "").trim();
            if (!redteam_cid) errors.push("Red-team receipt missing conversationId");
            if (redteam_cid && retired_ids.has(redteam_cid)) errors.push(`Red-team ID '${redteam_cid}' already retired`);
            if (redteam_cid && seen_auditors.has(redteam_cid)) errors.push(`Red-team ID '${redteam_cid}' overlaps blind auditor ID`);
            if (rt.aligned !== true) errors.push("Red-team receipt aligned !== true");
            if (redteam_cid) {
              consumed_entries.push({
                conversationId: redteam_cid,
                role: "redteam_steerer",
                status: "SIGNED_OFF",
                unit_id: "GLOBAL"
              });
            }
          } catch (e) {
            errors.push(`Invalid JSON in red-team receipt: ${redteam_path}`);
          }
        }
      }

      if (errors.length > 0) {
        return { passed: false, errors: errors };
      }

      let artifact_sha256 = this.computeArtifactsSha256(artifact_paths);
      let signoff_obj = {
        approved: true,
        artifact_sha256: artifact_sha256,
        consumed_auditors: consumed_entries.filter(function (arg0_e) { return arg0_e.role === "auditor"; }),
        defects_found: 0,
        redteam_auditor: redteam_cid || null,
        signed_utc: new Date().toISOString()
      };

      let prev_token = process.env.AW_STEERING_GATE_TOKEN;
      try {
        process.env.AW_STEERING_GATE_TOKEN = "AUTHORIZED_GATE_WRITE";
        fs.mkdirSync(path.dirname(signoff_path), { recursive: true });
        let tmp_path = `${signoff_path}.tmp.${process.pid}`;
        fs.writeFileSync(tmp_path, JSON.stringify(signoff_obj, null, 2) + "\n", "utf8");
        fs.renameSync(tmp_path, signoff_path);
        this.appendConsumedIds(history_path, consumed_entries);
      } finally {
        if (prev_token === undefined) delete process.env.AW_STEERING_GATE_TOKEN;
        else process.env.AW_STEERING_GATE_TOKEN = prev_token;
      }

      //Return statement
      return { passed: true, errors: [], signoff: signoff_obj };
    }
  };

  if (require.main === module) {
    let code = validate_signoff_gate.handleCli(process.argv.slice(2));
    process.exit(code);
  } else {
    module.exports = { validate_signoff_gate: validate_signoff_gate };
  }
}
