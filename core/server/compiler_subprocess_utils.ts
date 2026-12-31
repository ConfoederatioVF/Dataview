import { spawn, spawnSync, type ChildProcess } from 'child_process'
import os from 'os'

export interface CompilerSubprocessOptions {
  args: string[]
  below_normal?: boolean
  cwd: string
  log_prefix: string
  timeout_ms?: number
}

let DEFAULT_COMPILER_TIMEOUT_MS = 30*60*1000
let active_compiler_children = new Set<ChildProcess>()
let shutdown_hooks_installed = false


/**
 * Ensures any still-running background compiler subprocesses are killed cleanly if the host server exits,
 * preventing orphan processes and inherited-pipe supervisor deadlocks on Windows.
 *
 * @returns {void}
 */
function ensureShutdownHooksInstalled (): void {
  //Guard clauses
  if (shutdown_hooks_installed)
    return

  //Function body
  shutdown_hooks_installed = true
  let killAllSync = () => {
    active_compiler_children.forEach((arg0_child) => {
      if (!arg0_child || arg0_child.exitCode !== null)
        return
      if (process.platform === 'win32' && arg0_child.pid) {
        try {
          spawnSync('taskkill', ['/PID', String(arg0_child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 1500 })
        } catch {}
      }
      try {
        arg0_child.kill('SIGKILL')
      } catch {}
    })
    active_compiler_children.clear()
  }

  process.once('exit', killAllSync)
}


/**
 * Terminates a single child process tree cleanly across Windows and POSIX.
 *
 * @param {ChildProcess} arg0_child
 *
 * @returns {void}
 */
function terminateCompilerChild (arg0_child: ChildProcess): void {
  //Convert from parameters
  let child = arg0_child

  //Guard clauses
  if (!child || child.exitCode !== null)
    return

  //Function body
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      return
    } catch {}
  }
  try {
    child.kill('SIGKILL')
  } catch {}
}


/**
 * Spawns a background Node.js compiler script with stripped `NODE_OPTIONS`, below-normal OS priority,
 * bounded execution timeout, and automatic shutdown tracking.
 *
 * @param {CompilerSubprocessOptions} arg0_options
 *
 * @returns {Promise<void>}
 */
export function runBoundedCompilerSubprocessAsync (arg0_options: CompilerSubprocessOptions): Promise<void> {
  //Convert from parameters
  let options = arg0_options
  let timeout_ms = Math.max(30000, options.timeout_ms || DEFAULT_COMPILER_TIMEOUT_MS)

  //Function body
  ensureShutdownHooksInstalled()

  //Return statement
  return new Promise<void>((arg0_resolve, arg1_reject) => {
    let child_env: NodeJS.ProcessEnv = { ...process.env }
    delete child_env.NODE_OPTIONS

    let child = spawn(process.execPath, options.args, {
      cwd: options.cwd,
      env: child_env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    active_compiler_children.add(child)

    if (child.pid && options.below_normal !== false) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {}
    }

    let err_tail = ''
    let settled = false
    let timed_out = false

    let finish = (arg0_err?: Error) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      active_compiler_children.delete(child)
      if (arg0_err)
        arg1_reject(arg0_err)
      else
        arg0_resolve()
    }

    let timer = setTimeout(() => {
      if (settled)
        return
      timed_out = true
      terminateCompilerChild(child)
      finish(new Error(`${options.log_prefix} timed out after ${Math.round(timeout_ms/1000)}s`))
    }, timeout_ms)
    if (typeof timer.unref === 'function')
      timer.unref()

    let onChunk = (arg0_buf: Buffer, arg1_is_err: boolean) => {
      let text = arg0_buf.toString('utf8')
      if (arg1_is_err)
        err_tail = (err_tail + text).slice(-2000)
      let lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim()
        if (line)
          console.log(`[${options.log_prefix}] ${line}`)
      }
    }

    child.stdout?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, false))
    child.stderr?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, true))
    child.once('error', (arg0_err) => {
      finish(arg0_err)
    })
    child.once('close', (arg0_code) => {
      if (timed_out)
        return
      if (arg0_code === 0)
        finish()
      else
        finish(new Error(`${options.log_prefix} exited with code ${arg0_code}${err_tail ? `: ${err_tail.trim()}` : ''}`))
    })
  })
}


/**
 * Terminates all currently running background compiler subprocesses.
 *
 * @returns {void}
 */
export function shutdownActiveCompilerSubprocesses (): void {
  //Function body
  active_compiler_children.forEach((arg0_child) => {
    terminateCompilerChild(arg0_child)
  })
  active_compiler_children.clear()
}
