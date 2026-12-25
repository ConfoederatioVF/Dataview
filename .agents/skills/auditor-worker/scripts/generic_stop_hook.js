//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let MASTER_LOCK_NAME = "MASTER.lock.json";
  let TERMINAL_REASONS = new Set([
    "ERROR",
    "MAX_FORCED_INVOCATIONS",
    "MAX_INVOCATIONS",
    "MAX_TOKEN_BUDGET_EXCEEDED",
    "TERMINAL_CUSTOM_HOOK",
    "TERMINAL_STEP_TYPE",
    "USER_CANCELED"
  ]);

  let generic_stop_hook = {
    /**
     * Evaluates a Stop hook payload against campaign MASTER and unit lock files.
     * @alias generic_stop_hook.evaluatePayload
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *  @param {string} [arg1_options.state_dir]
     *
     * @returns {{ decision: string, reason?: string }}
     */
    evaluatePayload (arg0_payload, arg1_options) {
      //Convert from parameters
      let payload = (arg0_payload) ? arg0_payload : {};
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let conv_id = String(payload.conversationId || "").trim();
      let files = [];
      let state_dir = String(options.state_dir || process.env.AW_STATE_DIR || "");
      let term_reason = String(payload.terminationReason || "");

      //Guard clauses
      if (TERMINAL_REASONS.has(term_reason) || !conv_id || !state_dir || !fs.existsSync(state_dir)) {
        return { decision: "stop" };
      }

      //Function body
      files = fs.readdirSync(state_dir).filter(function (arg0_f) {
        return arg0_f.endsWith(".lock.json");
      });

      for (let i = 0; i < files.length; i++) {
        let lock = null;
        try {
          lock = JSON.parse(fs.readFileSync(path.join(state_dir, files[i]), "utf8"));
        } catch (e) {
          continue;
        }
        if (!lock || lock.active !== true) continue;

        if (files[i] === MASTER_LOCK_NAME) {
          if (lock.conv_id !== conv_id) continue;
          if (lock.waiting_for_subagents === true) return { decision: "stop" };

          let units_obj = lock.units || {};
          let keys = Object.keys(units_obj);
          let pending = keys.filter(function (arg0_k) {
            return units_obj[arg0_k] !== "APPROVED";
          });

          if (pending.length > 0) {
            return {
              decision: "continue",
              reason: `AUDITOR-WORKER MASTER STOP HOOK: ${pending.length} unit(s) remain unapproved (${pending.slice(0, 6).join(", ")}). Complete Worker + Blind Auditor verification or call steering_controller.js --set-waiting --value=true before awaiting subagents.`
            };
          }
          return {
            decision: "continue",
            reason: "AUDITOR-WORKER MASTER STOP HOOK: All units APPROVED. Run validate_signoff_gate.js and steering_controller.js --lift-master-hook before completing."
          };
        }

        let directive_str = (lock.prior_audit_directive) ?
          ` ${lock.prior_audit_directive}` : "";

        if (lock.worker_id === conv_id && lock.state === "WORKER_DRAFTING") {
          return {
            decision: "continue",
            reason: `AUDITOR-WORKER WORKER STOP HOOK (unit=${lock.unit}, round=${lock.round || 1}): Encode verified facts inside your scoped write_root and notify coordinator for --submit-unit.${directive_str}`
          };
        }

        if (lock.auditor_id === conv_id && lock.state === "AUDIT_PENDING") {
          return {
            decision: "continue",
            reason: `AUDITOR-WORKER AUDITOR STOP HOOK (unit=${lock.unit}, round=${lock.round || 1}): Audit all target records blindly and emit your structured receipt JSON (zero direct file writes).`
          };
        }
      }

      //Return statement
      return { decision: "stop" };
    },

    /**
     * Parses `--state-dir=<dir>` from CLI arguments.
     * @alias generic_stop_hook.parseCliOptions
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {{ state_dir?: string }}
     */
    parseCliOptions (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let options = {};

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let token = String(argv[i] || "");
        if (token.startsWith("--state-dir=")) options.state_dir = token.slice(12);
      }

      //Return statement
      return options;
    },

    /**
     * Reads complete stdin asynchronously.
     * @alias generic_stop_hook.readStdin
     *
     * @returns {Promise<string>}
     */
    readStdin () {
      //Return statement
      return new Promise(function (arg0_resolve) {
        let data = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", function (arg0_chunk) { data += arg0_chunk; });
        process.stdin.on("end", function () { arg0_resolve(data); });
      });
    }
  };

  if (require.main === module) {
    let cli_options = generic_stop_hook.parseCliOptions(process.argv.slice(2));
    generic_stop_hook.readStdin().then(function (arg0_raw) {
      let parsed = {};
      if (arg0_raw && arg0_raw.trim()) {
        try {
          parsed = JSON.parse(arg0_raw);
        } catch (e) {
          parsed = {};
        }
      }
      let out = generic_stop_hook.evaluatePayload(parsed, cli_options);
      process.stdout.write(JSON.stringify(out));
      process.exit(0);
    });
  } else {
    module.exports = { generic_stop_hook: generic_stop_hook };
  }
}
