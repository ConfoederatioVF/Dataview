//Import modules
let fs = require("node:fs");
let path = require("node:path");
let no_geometric_clipping_guard = require(path.resolve(__dirname, "../../../hooks/no_geometric_clipping_guard.js"));

//Initialise functions
{
  let AUDITOR_EXEC_TAG = "[AW_AUDITOR_EXEC]";
  let AUDITOR_READONLY_TAG = "[AW_AUDITOR_READONLY]";
  let NO_EXEC_ALLOWED_TOOLS = new Set([
    "edit_file",
    "exit_plan_mode",
    "finish",
    "read_file",
    "search_web",
    "send_message",
    "update_focus",
    "update_steps",
    "write_file"
  ]);
  let PRIVILEGED_FLAGS_REGEX = /steering_controller\.js.*--(?:approve-unit|reject-unit|bind-auditor|init-master|init-unit|set-waiting|lift-master-hook)|validate_signoff_gate\.js/i;
  let PROTECTED_TARGET_REGEX = /\.agents\/hooks\.json$|\.agents\/hooks\/|\.lock\.json$|auditor_signoff\.json$|auditor_history\.jsonl$/i;
  let SHELL_WRITE_BYPASS_REGEX = />\s*[^&|]|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|\b(?:rm|mv|cp|tee|sed\s+-i)\b|python\s+-c|node\s+-e/i;
  let WORKER_NO_EXEC_TAG = "[AW_WORKER_NO_EXEC]";
  let WORKER_SCOPED_EXEC_TAG = "[AW_WORKER_SCOPED_EXEC]";

  let generic_perm_guard = {
    /**
     * Detects the role profile and optional lock record for a PreToolUse payload.
     * @alias generic_perm_guard.detectRole
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *  @param {string} [arg1_options.state_dir]
     *
     * @returns {{ lock: Object|null, role: string }}
     */
    detectRole (arg0_payload, arg1_options) {
      //Convert from parameters
      let payload = (arg0_payload) ? arg0_payload : {};
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let conv_id = String(payload.conversationId || "").trim();
      let matched_lock = null;
      let role = "none";
      let state_dir = String(options.state_dir || process.env.AW_STATE_DIR || "");
      let transcript_path = String(payload.transcriptPath || "");
      let user_input = String(payload.lastUserInput || "");

      //Function body
      if (state_dir && fs.existsSync(state_dir)) {
        try {
          let files = fs.readdirSync(state_dir);
          for (let i = 0; i < files.length; i++) {
            if (!files[i].endsWith(".lock.json") || files[i] === "MASTER.lock.json") continue;
            let lock = JSON.parse(fs.readFileSync(path.join(state_dir, files[i]), "utf8"));
            if (!lock || lock.active !== true) continue;
            if (conv_id && lock.auditor_id === conv_id && conv_id !== "PENDING_AUDITOR") {
              matched_lock = lock;
              role = "AUDITOR_READONLY";
              break;
            }
            if (conv_id && lock.worker_id === conv_id) {
              matched_lock = lock;
              role = String(lock.profile || "KB_NO_EXEC");
              break;
            }
          }
        } catch (e) {
          //Fall through to tag/transcript detection
        }
      }

      if (role === "none") {
        role = this.matchTag(user_input);
      } else if (role === "AUDITOR_READONLY" && user_input.includes(AUDITOR_EXEC_TAG)) {
        role = "AUDITOR_EXEC";
      }

      if (role === "none" && transcript_path && fs.existsSync(transcript_path)) {
        try {
          let fd = fs.openSync(transcript_path, "r");
          let buf = Buffer.alloc(16384);
          let bytes_read = fs.readSync(fd, buf, 0, 16384, 0);
          fs.closeSync(fd);
          role = this.matchTag(buf.toString("utf8", 0, bytes_read));
        } catch (e) {
          role = "none";
        }
      }

      //Return statement
      return { lock: matched_lock, role: role };
    },

    /**
     * Evaluates a PreToolUse payload against separation-of-powers and signoff-lock rules.
     * @alias generic_perm_guard.evaluatePayload
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *  @param {string} [arg1_options.state_dir]
     *  @param {string} [arg1_options.worker_write_root]
     *
     * @returns {{ decision: string, reason?: string }}
     */
    evaluatePayload (arg0_payload, arg1_options) {
      //Convert from parameters
      let payload = (arg0_payload) ? arg0_payload : {};
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let detection = this.detectRole(payload, options);
      let lock = detection.lock;
      let raw_path = "";
      let role = detection.role;
      let tool_call = payload.toolCall || {};
      let tool_args = tool_call.args || {};
      let tool_name = String(tool_call.name || "").toLowerCase();

      //Function body
      if (tool_name === "write_file" || tool_name === "edit_file") {
        let geo_verdict = no_geometric_clipping_guard.evaluatePayload(payload);
        if (geo_verdict && geo_verdict.decision === "deny") {
          return geo_verdict;
        }
        raw_path = String(tool_args.Path || tool_args.path || tool_args.TargetFile || "");
        if (raw_path) {
          let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
          if (norm_path.endsWith("/auditor_signoff.json") && process.env.AW_STEERING_GATE_TOKEN !== "AUTHORIZED_GATE_WRITE") {
            return {
              decision: "deny",
              reason: "AW-LOCK violation: auditor_signoff.json is cryptographically locked. Only validate_signoff_gate.js may write it after verifying receipts."
            };
          }
        }
      }

      if (role === "none") {
        return { decision: "allow" };
      }

      if (role === "AUDITOR_READONLY" || role === "AUDITOR_EXEC") {
        if (tool_name === "write_file" || tool_name === "edit_file") {
          return {
            decision: "deny",
            reason: `Blind ${role} auditor is strictly read-only: write_file and edit_file are denied.`
          };
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          if (role === "AUDITOR_READONLY" && SHELL_WRITE_BYPASS_REGEX.test(cmd)) {
            return {
              decision: "deny",
              reason: "Blind AUDITOR_READONLY cannot invoke shell writes, redirections, or inline interpreters."
            };
          }
          if (PROTECTED_TARGET_REGEX.test(cmd.replace(/\\/g, "/")) && SHELL_WRITE_BYPASS_REGEX.test(cmd)) {
            return {
              decision: "deny",
              reason: "Auditor cannot mutate hook, lock, or signoff files via shell."
            };
          }
        }
        return { decision: "allow" };
      }

      if (role === "KB_NO_EXEC") {
        if (!NO_EXEC_ALLOWED_TOOLS.has(tool_name)) {
          return {
            decision: "deny",
            reason: "KB_NO_EXEC worker permission boundary: run_command and non-editing tools are denied."
          };
        }
        if (tool_name === "write_file" || tool_name === "edit_file") {
          let write_check = this.validateWorkerWritePath(raw_path, lock, options);
          if (!write_check.allowed) return { decision: "deny", reason: write_check.reason };
        }
        return { decision: "allow" };
      }

      if (role === "SCOPED_EXEC") {
        if (tool_name === "write_file" || tool_name === "edit_file") {
          let write_check = this.validateWorkerWritePath(raw_path, lock, options);
          if (!write_check.allowed) return { decision: "deny", reason: write_check.reason };
        } else if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          if (PRIVILEGED_FLAGS_REGEX.test(cmd) || /auditor_signoff\.json|MASTER\.lock\.json|auditor_history\.jsonl/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "SCOPED_EXEC worker cannot invoke privileged steering_controller flags or mutate signoff/lock files."
            };
          }
        }
        return { decision: "allow" };
      }

      //Return statement
      return { decision: "allow" };
    },

    /**
     * Matches canonical role tags in a prompt or transcript string.
     * @alias generic_perm_guard.matchTag
     *
     * @param {string} arg0_text
     *
     * @returns {string}
     */
    matchTag (arg0_text) {
      //Convert from parameters
      let text = String(arg0_text || "");

      //Function body
      if (text.includes(AUDITOR_EXEC_TAG)) return "AUDITOR_EXEC";
      if (text.includes(AUDITOR_READONLY_TAG)) return "AUDITOR_READONLY";
      if (text.includes(WORKER_NO_EXEC_TAG)) return "KB_NO_EXEC";
      if (text.includes(WORKER_SCOPED_EXEC_TAG)) return "SCOPED_EXEC";

      //Return statement
      return "none";
    },

    /**
     * Extracts `--state-dir` and `--write-root` overrides from CLI args.
     * @alias generic_perm_guard.parseCliOptions
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {{ state_dir?: string, worker_write_root?: string }}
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
        else if (token.startsWith("--write-root=")) options.worker_write_root = token.slice(13);
      }

      //Return statement
      return options;
    },

    /**
     * Validates that a worker write target is outside protected files and inside write_root (when set).
     * @alias generic_perm_guard.validateWorkerWritePath
     *
     * @param {string} arg0_raw_path
     * @param {Object|null} arg1_lock
     * @param {Object} [arg2_options]
     *
     * @returns {{ allowed: boolean, reason?: string }}
     */
    validateWorkerWritePath (arg0_raw_path, arg1_lock, arg2_options) {
      //Convert from parameters
      let raw_path = String(arg0_raw_path || "");
      let lock = (arg1_lock) ? arg1_lock : null;
      let options = (arg2_options) ? arg2_options : {};

      //Guard clauses
      if (!raw_path) return { allowed: true };

      //Declare local instance variables
      let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
      let write_root = String(
        (lock && lock.write_root) ? lock.write_root : (options.worker_write_root || process.env.AW_WORKER_WRITE_ROOT || "")
      ).trim();

      //Function body
      if (PROTECTED_TARGET_REGEX.test(norm_path)) {
        return {
          allowed: false,
          reason: "Worker cannot modify .agents/hooks, lock files, auditor_signoff.json, or auditor_history.jsonl."
        };
      }
      if (write_root) {
        let norm_root = path.resolve(write_root).replace(/\\/g, "/").toLowerCase();
        if (!norm_root.endsWith("/")) norm_root = `${norm_root}/`;
        if (!norm_path.startsWith(norm_root) && norm_path !== norm_root.slice(0, -1)) {
          return {
            allowed: false,
            reason: `Worker write scope restricted to '${norm_root}'.`
          };
        }
      }

      //Return statement
      return { allowed: true };
    }
  };

  if (require.main === module) {
    let raw_stdin = "";
    try {
      raw_stdin = fs.readFileSync(0, "utf8");
    } catch (e) {
      raw_stdin = "";
    }
    let parsed = {};
    if (raw_stdin && raw_stdin.trim()) {
      try {
        parsed = JSON.parse(raw_stdin);
      } catch (e) {
        parsed = {};
      }
    }
    let cli_options = generic_perm_guard.parseCliOptions(process.argv.slice(2));
    let verdict = generic_perm_guard.evaluatePayload(parsed, cli_options);
    process.stdout.write(JSON.stringify(verdict));
    process.exit(0);
  } else {
    module.exports = { generic_perm_guard: generic_perm_guard };
  }
}
