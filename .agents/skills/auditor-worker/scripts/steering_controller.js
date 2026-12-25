//Import modules
let fs = require("node:fs");
let os = require("node:os");
let path = require("node:path");

//Initialise functions
{
  let MASTER_LOCK_NAME = "MASTER.lock.json";
  let VALID_PROFILES = new Set(["KB_NO_EXEC", "SCOPED_EXEC"]);

  let steering_controller = {
    /**
     * Appends a retired auditor conversation record into auditor_history.jsonl if not already present.
     * @alias steering_controller.appendHistoryRecord
     *
     * @param {string} arg0_state_dir
     * @param {Object} arg1_record
     *
     * @returns {boolean}
     */
    appendHistoryRecord (arg0_state_dir, arg1_record) {
      //Convert from parameters
      let state_dir = (arg0_state_dir) ? String(arg0_state_dir) : "";
      let record = (arg1_record) ? arg1_record : {};

      //Guard clauses
      if (!state_dir || !record.conversationId) {
        console.error("steering_controller.appendHistoryRecord: state_dir and record.conversationId are required.");
        return false;
      }

      //Declare local instance variables
      let history_path = path.join(state_dir, "auditor_history.jsonl");
      let retired_set = this.loadRetiredAuditors(state_dir);

      //Function body
      this.ensureDir(state_dir);
      if (retired_set.has(String(record.conversationId))) return true;
      let entry = {
        conversationId: String(record.conversationId),
        recorded_utc: new Date().toISOString(),
        role: String(record.role || "auditor"),
        status: String(record.status || "CONSUMED"),
        unit: String(record.unit || "")
      };
      fs.appendFileSync(history_path, JSON.stringify(entry) + "\n", "utf8");

      //Return statement
      return true;
    },

    /**
     * Approves a unit after blind audit pass, retires the auditor ID, and updates MASTER.lock.json.
     * @alias steering_controller.approveUnit
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.auditor_id
     *  @param {string} arg0_options.state_dir
     *  @param {string} arg0_options.unit
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    approveUnit (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let auditor_id = String(options.auditor_id || "").trim();
      let master_lock = null;
      let master_path = "";
      let state_dir = String(options.state_dir || "");
      let unit = String(options.unit || "").trim();
      let unit_lock = null;
      let unit_path = "";

      //Guard clauses
      if (!state_dir || !unit || !auditor_id) {
        return { ok: false, reason: "Missing required state_dir, unit, or auditor_id." };
      }

      unit_path = this.getUnitLockPath(state_dir, unit);
      unit_lock = this.readJson(unit_path);
      if (!unit_lock) {
        return { ok: false, reason: `Unit lock not found for '${unit}'.` };
      }
      if (unit_lock.auditor_id !== auditor_id) {
        return { ok: false, reason: `Auditor ID mismatch for '${unit}' (expected '${unit_lock.auditor_id}', got '${auditor_id}').` };
      }
      if (unit_lock.worker_id === auditor_id) {
        return { ok: false, reason: "Separation of powers violation: worker cannot approve its own unit." };
      }

      //Function body
      unit_lock.active = false;
      unit_lock.state = "APPROVED";
      unit_lock.updated_utc = new Date().toISOString();
      this.writeJson(unit_path, unit_lock);
      this.appendHistoryRecord(state_dir, { conversationId: auditor_id, role: "auditor", status: "APPROVED", unit: unit });

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      master_lock = this.readJson(master_path);
      if (master_lock && master_lock.units) {
        master_lock.units[unit] = "APPROVED";
        master_lock.updated_utc = new Date().toISOString();
        this.writeJson(master_path, master_lock);
      }

      //Return statement
      return { ok: true, lock: unit_lock };
    },

    /**
     * Binds a fresh, non-retired blind auditor conversationId onto a unit lock.
     * @alias steering_controller.bindAuditor
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.auditor_id
     *  @param {string} arg0_options.state_dir
     *  @param {string} arg0_options.unit
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    bindAuditor (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let auditor_id = String(options.auditor_id || "").trim();
      let retired_set = null;
      let state_dir = String(options.state_dir || "");
      let unit = String(options.unit || "").trim();
      let unit_lock = null;
      let unit_path = "";

      //Guard clauses
      if (!state_dir || !unit || !auditor_id) {
        return { ok: false, reason: "Missing required state_dir, unit, or auditor_id." };
      }

      unit_path = this.getUnitLockPath(state_dir, unit);
      unit_lock = this.readJson(unit_path);
      if (!unit_lock) {
        return { ok: false, reason: `Unit lock not found for '${unit}'.` };
      }
      if (unit_lock.worker_id && unit_lock.worker_id === auditor_id) {
        return { ok: false, reason: "Separation of powers violation: worker_id cannot equal auditor_id." };
      }

      retired_set = this.loadRetiredAuditors(state_dir);
      if (retired_set.has(auditor_id)) {
        return { ok: false, reason: `Single-use invariant violation: auditor '${auditor_id}' is already retired in auditor_history.jsonl.` };
      }

      //Function body
      unit_lock.auditor_id = auditor_id;
      unit_lock.updated_utc = new Date().toISOString();
      this.writeJson(unit_path, unit_lock);

      //Return statement
      return { ok: true, lock: unit_lock };
    },

    /**
     * Ensures a directory exists on disk.
     * @alias steering_controller.ensureDir
     *
     * @param {string} arg0_dir_path
     *
     * @returns {boolean}
     */
    ensureDir (arg0_dir_path) {
      //Convert from parameters
      let dir_path = (arg0_dir_path) ? String(arg0_dir_path) : "";

      //Guard clauses
      if (!dir_path) return false;

      //Function body
      if (!fs.existsSync(dir_path)) {
        fs.mkdirSync(dir_path, { recursive: true });
      }

      //Return statement
      return true;
    },

    /**
     * Builds the canonical lock file path for a named campaign unit.
     * @alias steering_controller.getUnitLockPath
     *
     * @param {string} arg0_state_dir
     * @param {string} arg1_unit
     *
     * @returns {string}
     */
    getUnitLockPath (arg0_state_dir, arg1_unit) {
      //Convert from parameters
      let state_dir = String(arg0_state_dir || "");
      let unit = String(arg1_unit || "").replace(/[^a-zA-Z0-9_.-]/g, "_");

      //Return statement
      return path.join(state_dir, `${unit}.lock.json`);
    },

    /**
     * Parses CLI arguments and executes the requested steering controller action.
     * @alias steering_controller.handleCli
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {number}
     */
    handleCli (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let flags = this.parseArgs(argv);
      let result = null;
      let state_dir = (flags["state-dir"]) ? String(flags["state-dir"]) : String(process.env.AW_STATE_DIR || "");

      //Function body
      if (flags["self-test"]) {
        result = this.runSelfTest();
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
        return (result.ok) ? 0 : 1;
      }

      if (!state_dir) {
        console.error("steering_controller: --state-dir=<dir> (or AW_STATE_DIR) is required.");
        return 1;
      }

      if (flags["init-master"]) {
        let units = String(flags.units || "").split(",").map(function (arg0_s) {
          return arg0_s.trim();
        }).filter(Boolean);
        result = this.initMaster({
          contract: flags.contract || "",
          conv_id: flags["conv-id"] || "",
          state_dir: state_dir,
          units: units
        });
      } else if (flags["init-unit"]) {
        result = this.initUnit({
          profile: flags.profile || "KB_NO_EXEC",
          state_dir: state_dir,
          unit: flags.unit || "",
          worker_id: flags["worker-id"] || "",
          write_root: flags["write-root"] || ""
        });
      } else if (flags["bind-auditor"]) {
        result = this.bindAuditor({
          auditor_id: flags["auditor-id"] || "",
          state_dir: state_dir,
          unit: flags.unit || ""
        });
      } else if (flags["submit-unit"]) {
        result = this.submitUnit({
          state_dir: state_dir,
          unit: flags.unit || ""
        });
      } else if (flags["approve-unit"]) {
        result = this.approveUnit({
          auditor_id: flags["auditor-id"] || "",
          state_dir: state_dir,
          unit: flags.unit || ""
        });
      } else if (flags["reject-unit"]) {
        result = this.rejectUnit({
          auditor_id: flags["auditor-id"] || "",
          findings: flags.findings || "",
          state_dir: state_dir,
          unit: flags.unit || ""
        });
      } else if (flags["set-waiting"]) {
        let raw_val = String(flags.value || "").toLowerCase();
        result = this.setWaiting({
          state_dir: state_dir,
          value: (raw_val === "true" || raw_val === "1")
        });
      } else if (flags["lift-master-hook"]) {
        result = this.liftMasterHook({ state_dir: state_dir });
      } else if (flags.status) {
        result = this.readStatus(state_dir);
      } else {
        console.error("steering_controller: No valid action specified.");
        return 1;
      }

      process.stdout.write(JSON.stringify(result, null, 2) + "\n");

      //Return statement
      return (result && result.ok === false) ? 1 : 0;
    },

    /**
     * Initialises MASTER.lock.json for a campaign coordinator.
     * @alias steering_controller.initMaster
     *
     * @param {Object} arg0_options
     *  @param {string} [arg0_options.contract]
     *  @param {string} arg0_options.conv_id
     *  @param {string} arg0_options.state_dir
     *  @param {Array<string>} arg0_options.units
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    initMaster (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let conv_id = String(options.conv_id || "").trim();
      let master_lock = null;
      let state_dir = String(options.state_dir || "");
      let units_array = Array.isArray(options.units) ? options.units : [];
      let units_obj = {};

      //Guard clauses
      if (!state_dir || !conv_id || units_array.length === 0) {
        return { ok: false, reason: "Missing required state_dir, conv_id, or non-empty units list." };
      }

      //Function body
      this.ensureDir(state_dir);
      for (let i = 0; i < units_array.length; i++) {
        let unit_key = String(units_array[i]).trim();
        if (unit_key) units_obj[unit_key] = "PENDING";
      }

      master_lock = {
        active: true,
        contract_path: String(options.contract || ""),
        conv_id: conv_id,
        created_utc: new Date().toISOString(),
        units: units_obj,
        updated_utc: new Date().toISOString(),
        waiting_for_subagents: false
      };
      this.writeJson(path.join(state_dir, MASTER_LOCK_NAME), master_lock);

      //Return statement
      return { ok: true, lock: master_lock };
    },

    /**
     * Initialises a unit lock file in WORKER_DRAFTING state.
     * @alias steering_controller.initUnit
     *
     * @param {Object} arg0_options
     *  @param {string} [arg0_options.profile="KB_NO_EXEC"]
     *  @param {string} arg0_options.state_dir
     *  @param {string} arg0_options.unit
     *  @param {string} arg0_options.worker_id
     *  @param {string} [arg0_options.write_root]
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    initUnit (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let master_path = "";
      let profile = String(options.profile || "KB_NO_EXEC").toUpperCase();
      let state_dir = String(options.state_dir || "");
      let unit = String(options.unit || "").trim();
      let unit_lock = null;
      let worker_id = String(options.worker_id || "").trim();
      let write_root = String(options.write_root || "").trim();

      //Guard clauses
      if (!state_dir || !unit || !worker_id) {
        return { ok: false, reason: "Missing required state_dir, unit, or worker_id." };
      }
      if (!VALID_PROFILES.has(profile)) {
        return { ok: false, reason: `Invalid profile '${profile}'. Allowed: KB_NO_EXEC, SCOPED_EXEC.` };
      }

      //Function body
      this.ensureDir(state_dir);
      unit_lock = {
        active: true,
        auditor_id: "PENDING_AUDITOR",
        escalate: false,
        findings: [],
        prior_audit_directive: "",
        profile: profile,
        round: 1,
        state: "WORKER_DRAFTING",
        unit: unit,
        updated_utc: new Date().toISOString(),
        worker_id: worker_id,
        write_root: (write_root) ? path.resolve(write_root).replace(/\\/g, "/").toLowerCase() : ""
      };
      this.writeJson(this.getUnitLockPath(state_dir, unit), unit_lock);

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      let master_lock = this.readJson(master_path);
      if (master_lock) {
        if (!master_lock.units) master_lock.units = {};
        master_lock.units[unit] = "WORKER_DRAFTING";
        master_lock.updated_utc = new Date().toISOString();
        this.writeJson(master_path, master_lock);
      }

      //Return statement
      return { ok: true, lock: unit_lock };
    },

    /**
     * Lifts the master stop hook once every campaign unit is APPROVED.
     * @alias steering_controller.liftMasterHook
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.state_dir
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    liftMasterHook (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let master_lock = null;
      let master_path = "";
      let pending = [];
      let state_dir = String(options.state_dir || "");
      let units_obj = {};

      //Guard clauses
      if (!state_dir) {
        return { ok: false, reason: "Missing state_dir." };
      }

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      master_lock = this.readJson(master_path);
      if (!master_lock) {
        return { ok: false, reason: "MASTER.lock.json not found." };
      }

      units_obj = master_lock.units || {};
      let keys = Object.keys(units_obj);
      for (let i = 0; i < keys.length; i++) {
        if (units_obj[keys[i]] !== "APPROVED") {
          pending.push(`${keys[i]}=${units_obj[keys[i]]}`);
        }
      }
      if (pending.length > 0) {
        return { ok: false, reason: `Cannot lift master hook while pending units remain: ${pending.join(", ")}.` };
      }

      //Function body
      master_lock.active = false;
      master_lock.waiting_for_subagents = false;
      master_lock.updated_utc = new Date().toISOString();
      this.writeJson(master_path, master_lock);

      //Return statement
      return { ok: true, lock: master_lock };
    },

    /**
     * Loads the set of retired auditor conversationIds from auditor_history.jsonl.
     * @alias steering_controller.loadRetiredAuditors
     *
     * @param {string} arg0_state_dir
     *
     * @returns {Set<string>}
     */
    loadRetiredAuditors (arg0_state_dir) {
      //Convert from parameters
      let state_dir = String(arg0_state_dir || "");

      //Declare local instance variables
      let history_path = path.join(state_dir, "auditor_history.jsonl");
      let retired_set = new Set();

      //Guard clauses
      if (!state_dir || !fs.existsSync(history_path)) return retired_set;

      //Function body
      let lines = fs.readFileSync(history_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let trimmed = lines[i].trim();
        if (!trimmed) continue;
        try {
          let parsed = JSON.parse(trimmed);
          if (parsed && parsed.conversationId) {
            retired_set.add(String(parsed.conversationId));
          }
        } catch (e) {
          //Skip malformed history line
        }
      }

      //Return statement
      return retired_set;
    },

    /**
     * Parses `--key=value` and `--flag` style CLI arguments.
     * @alias steering_controller.parseArgs
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {Object}
     */
    parseArgs (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let flags = {};

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let token = String(argv[i] || "");
        if (!token.startsWith("--")) continue;
        let eq_idx = token.indexOf("=");
        if (eq_idx !== -1) {
          let key = token.slice(2, eq_idx);
          flags[key] = token.slice(eq_idx + 1);
        } else {
          let key = token.slice(2);
          let next = argv[i + 1];
          if (next && !String(next).startsWith("--")) {
            flags[key] = next;
            i++;
          } else {
            flags[key] = true;
          }
        }
      }

      //Return statement
      return flags;
    },

    /**
     * Safely reads and parses a JSON file, returning null if missing or invalid.
     * @alias steering_controller.readJson
     *
     * @param {string} arg0_file_path
     *
     * @returns {Object|null}
     */
    readJson (arg0_file_path) {
      //Convert from parameters
      let file_path = String(arg0_file_path || "");

      //Guard clauses
      if (!file_path || !fs.existsSync(file_path)) return null;

      //Function body
      try {
        return JSON.parse(fs.readFileSync(file_path, "utf8"));
      } catch (e) {
        return null;
      }
    },

    /**
     * Reads current MASTER and unit lock statuses in state_dir.
     * @alias steering_controller.readStatus
     *
     * @param {string} arg0_state_dir
     *
     * @returns {{ ok: boolean, master: Object|null, retired_count: number, units: Object }}
     */
    readStatus (arg0_state_dir) {
      //Convert from parameters
      let state_dir = String(arg0_state_dir || "");

      //Declare local instance variables
      let master_lock = this.readJson(path.join(state_dir, MASTER_LOCK_NAME));
      let retired_count = this.loadRetiredAuditors(state_dir).size;
      let units_map = {};

      //Guard clauses
      if (!state_dir || !fs.existsSync(state_dir)) {
        return { ok: true, master: null, retired_count: 0, units: {} };
      }

      //Function body
      let files = fs.readdirSync(state_dir);
      for (let i = 0; i < files.length; i++) {
        if (files[i].endsWith(".lock.json") && files[i] !== MASTER_LOCK_NAME) {
          let parsed = this.readJson(path.join(state_dir, files[i]));
          if (parsed && parsed.unit) units_map[parsed.unit] = parsed;
        }
      }

      //Return statement
      return {
        ok: true,
        master: master_lock,
        retired_count: retired_count,
        units: units_map
      };
    },

    /**
     * Rejects a unit back to WORKER_DRAFTING, increments round, records findings, and retires the auditor ID.
     * @alias steering_controller.rejectUnit
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.auditor_id
     *  @param {string} arg0_options.findings
     *  @param {string} arg0_options.state_dir
     *  @param {string} arg0_options.unit
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    rejectUnit (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let auditor_id = String(options.auditor_id || "").trim();
      let findings_text = String(options.findings || "").trim();
      let master_lock = null;
      let master_path = "";
      let next_round = 1;
      let state_dir = String(options.state_dir || "");
      let unit = String(options.unit || "").trim();
      let unit_lock = null;
      let unit_path = "";

      //Guard clauses
      if (!state_dir || !unit || !auditor_id) {
        return { ok: false, reason: "Missing required state_dir, unit, or auditor_id." };
      }

      unit_path = this.getUnitLockPath(state_dir, unit);
      unit_lock = this.readJson(unit_path);
      if (!unit_lock) {
        return { ok: false, reason: `Unit lock not found for '${unit}'.` };
      }
      if (unit_lock.auditor_id !== auditor_id) {
        return { ok: false, reason: `Auditor ID mismatch for '${unit}'.` };
      }

      //Function body
      this.appendHistoryRecord(state_dir, { conversationId: auditor_id, role: "auditor", status: "REJECTED_RETIRED", unit: unit });
      next_round = Number(unit_lock.round || 1) + 1;
      if (!Array.isArray(unit_lock.findings)) unit_lock.findings = [];
      if (findings_text) unit_lock.findings.push(findings_text);

      unit_lock.auditor_id = "PENDING_AUDITOR";
      unit_lock.escalate = (next_round >= 3);
      unit_lock.prior_audit_directive = (findings_text) ?
        `PRIOR AUDIT DIRECTIVE (Round ${next_round - 1}): ${findings_text}` :
        unit_lock.prior_audit_directive;
      unit_lock.round = next_round;
      unit_lock.state = "WORKER_DRAFTING";
      unit_lock.updated_utc = new Date().toISOString();
      this.writeJson(unit_path, unit_lock);

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      master_lock = this.readJson(master_path);
      if (master_lock && master_lock.units) {
        master_lock.units[unit] = "WORKER_DRAFTING";
        master_lock.updated_utc = new Date().toISOString();
        this.writeJson(master_path, master_lock);
      }

      //Return statement
      return { ok: true, lock: unit_lock };
    },

    /**
     * Runs an isolated lifecycle self-test inside os.tmpdir() and cleans up afterwards.
     * @alias steering_controller.runSelfTest
     *
     * @returns {{ ok: boolean, checks: Array<string>, error?: string }}
     */
    runSelfTest () {
      //Declare local instance variables
      let checks = [];
      let tmp_dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-selftest-"));

      //Function body
      try {
        let r1 = this.initMaster({ state_dir: tmp_dir, conv_id: "coord-1", units: ["u1"] });
        if (!r1.ok) throw new Error("initMaster failed");
        checks.push("initMaster");

        let r2 = this.initUnit({ state_dir: tmp_dir, unit: "u1", worker_id: "w-1", profile: "KB_NO_EXEC", write_root: tmp_dir });
        if (!r2.ok) throw new Error("initUnit failed");
        checks.push("initUnit");

        let r3 = this.submitUnit({ state_dir: tmp_dir, unit: "u1" });
        if (!r3.ok || r3.lock.state !== "AUDIT_PENDING") throw new Error("submitUnit failed");
        checks.push("submitUnit");

        let r_self_bind = this.bindAuditor({ state_dir: tmp_dir, unit: "u1", auditor_id: "w-1" });
        if (r_self_bind.ok) throw new Error("Self-binding worker as auditor should fail");
        checks.push("rejectSelfBind");

        let r4 = this.bindAuditor({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-1" });
        if (!r4.ok) throw new Error("bindAuditor a-1 failed");
        checks.push("bindAuditor");

        let r5 = this.rejectUnit({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-1", findings: "UNSUPPORTED_CLAIM on row 1" });
        if (!r5.ok || r5.lock.round !== 2 || r5.lock.state !== "WORKER_DRAFTING") throw new Error("rejectUnit failed");
        checks.push("rejectUnit");

        let r_reuse = this.bindAuditor({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-1" });
        if (r_reuse.ok) throw new Error("Retired auditor reuse should fail");
        checks.push("rejectRetiredReuse");

        this.submitUnit({ state_dir: tmp_dir, unit: "u1" });
        this.bindAuditor({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-2" });
        let r6 = this.rejectUnit({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-2", findings: "Still unattested" });
        if (!r6.ok || r6.lock.round !== 3 || !r6.lock.escalate) throw new Error("round >= 3 escalation failed");
        checks.push("round3Escalation");

        this.submitUnit({ state_dir: tmp_dir, unit: "u1" });
        this.bindAuditor({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-3" });
        let r7 = this.approveUnit({ state_dir: tmp_dir, unit: "u1", auditor_id: "a-3" });
        if (!r7.ok || r7.lock.state !== "APPROVED") throw new Error("approveUnit failed");
        checks.push("approveUnit");

        let r8 = this.liftMasterHook({ state_dir: tmp_dir });
        if (!r8.ok || r8.lock.active !== false) throw new Error("liftMasterHook failed");
        checks.push("liftMasterHook");

        //Return statement
        return { ok: true, checks: checks };
      } catch (e) {
        return { ok: false, checks: checks, error: String(e.message || e) };
      } finally {
        fs.rmSync(tmp_dir, { recursive: true, force: true });
      }
    },

    /**
     * Toggles waiting_for_subagents on MASTER.lock.json.
     * @alias steering_controller.setWaiting
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.state_dir
     *  @param {boolean} arg0_options.value
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    setWaiting (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let master_lock = null;
      let master_path = "";
      let state_dir = String(options.state_dir || "");

      //Guard clauses
      if (!state_dir) {
        return { ok: false, reason: "Missing state_dir." };
      }

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      master_lock = this.readJson(master_path);
      if (!master_lock) {
        return { ok: false, reason: "MASTER.lock.json not found." };
      }

      //Function body
      master_lock.waiting_for_subagents = Boolean(options.value);
      master_lock.updated_utc = new Date().toISOString();
      this.writeJson(master_path, master_lock);

      //Return statement
      return { ok: true, lock: master_lock };
    },

    /**
     * Transitions a unit lock from WORKER_DRAFTING to AUDIT_PENDING.
     * @alias steering_controller.submitUnit
     *
     * @param {Object} arg0_options
     *  @param {string} arg0_options.state_dir
     *  @param {string} arg0_options.unit
     *
     * @returns {{ ok: boolean, lock?: Object, reason?: string }}
     */
    submitUnit (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let master_lock = null;
      let master_path = "";
      let state_dir = String(options.state_dir || "");
      let unit = String(options.unit || "").trim();
      let unit_lock = null;
      let unit_path = "";

      //Guard clauses
      if (!state_dir || !unit) {
        return { ok: false, reason: "Missing required state_dir or unit." };
      }

      unit_path = this.getUnitLockPath(state_dir, unit);
      unit_lock = this.readJson(unit_path);
      if (!unit_lock) {
        return { ok: false, reason: `Unit lock not found for '${unit}'.` };
      }

      //Function body
      unit_lock.state = "AUDIT_PENDING";
      unit_lock.updated_utc = new Date().toISOString();
      this.writeJson(unit_path, unit_lock);

      master_path = path.join(state_dir, MASTER_LOCK_NAME);
      master_lock = this.readJson(master_path);
      if (master_lock && master_lock.units) {
        master_lock.units[unit] = "AUDIT_PENDING";
        master_lock.updated_utc = new Date().toISOString();
        this.writeJson(master_path, master_lock);
      }

      //Return statement
      return { ok: true, lock: unit_lock };
    },

    /**
     * Atomically writes JSON to disk via temp file rename.
     * @alias steering_controller.writeJson
     *
     * @param {string} arg0_file_path
     * @param {Object} arg1_data
     */
    writeJson (arg0_file_path, arg1_data) {
      //Convert from parameters
      let file_path = String(arg0_file_path || "");
      let data = (arg1_data) ? arg1_data : {};

      //Declare local instance variables
      let tmp_path = `${file_path}.tmp.${process.pid}`;

      //Function body
      this.ensureDir(path.dirname(file_path));
      fs.writeFileSync(tmp_path, JSON.stringify(data, null, 2) + "\n", "utf8");
      fs.renameSync(tmp_path, file_path);
    }
  };

  if (require.main === module) {
    let code = steering_controller.handleCli(process.argv.slice(2));
    process.exit(code);
  } else {
    module.exports = { steering_controller: steering_controller };
  }
}
