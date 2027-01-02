/**
 * Low-latency in-memory IP ban & IP delisting matcher backed by SQLite `ip_rules`.
 *
 * Supports exact IPv4, IPv6, IPv4-mapped IPv6 (`::ffff:a.b.c.d`), and IPv4/IPv6 CIDR
 * subnet ranges (e.g. `203.0.113.0/24`) for both moderation and future DDoS mitigation.
 * Batches blocked-hit counter writes so DDoS traffic never triggers per-request disk I/O.
 *
 * @module core/server/security_ip_guard
 */

import net from 'net'
import path from 'path'
import { loadServerAuthConfig } from './auth_config_loader.ts'
import { getOrInitAuthDatabase } from './auth_store.ts'
import { listIpRules, type IpRuleType, type StoredIpRule } from './admin_store.ts'

export interface ParsedIpPattern {
  canonical: string
  family: 4 | 6
  is_cidr: boolean
  network_int: bigint
  prefix_len: number
}

interface CachedCidrRule {
  family: 4 | 6
  mask: bigint
  network_int: bigint
  rule: StoredIpRule
}

interface GuardCacheEntry {
  cidr_rules: CachedCidrRule[]
  exact_rules: Map<string, StoredIpRule>
  loaded_at_ms: number
  pending_hits: Map<string, { count: number; last_hit_at: number }>
  root_dir: string
  config_dir: string
}

let CACHE_REFRESH_MS = 30000
let HIT_FLUSH_INTERVAL_MS = 10000
let guard_caches = new Map<string, GuardCacheEntry>()
let hit_flush_timer: NodeJS.Timeout | null = null


/**
 * Evaluates whether a client IP matches any active `ban` or `delist` rule.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_raw_ip
 * @param {IpRuleType} [arg3_rule_type]
 *
 * @returns {StoredIpRule | null}
 */
export function checkIpRuleMatch (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_raw_ip: string,
  arg3_rule_type?: IpRuleType
): StoredIpRule | null {
  //Convert from parameters
  let config_dir = path.resolve(arg1_config_dir)
  let raw_ip = arg2_raw_ip
  let root_dir = path.resolve(arg0_root_dir)
  let rule_type = arg3_rule_type

  //Declare local instance variables
  let norm_ip = normaliseClientIp(raw_ip)
  if (!norm_ip)
    return null

  let entry = getOrLoadGuardCache(root_dir, config_dir)
  let now_ms = Date.now()

  //Function body
  //1. O(1) exact IP lookup
  let exact = entry.exact_rules.get(norm_ip)
  if (exact && (exact.expires_at === null || exact.expires_at > now_ms)) {
    if (!rule_type || exact.rule_type === rule_type)
      return exact
  }

  //2. CIDR subnet scan (only if CIDR rules exist)
  if (entry.cidr_rules.length === 0)
    return null

  let parsed_client = parseSingleIpToBigInt(norm_ip)
  if (!parsed_client)
    return null

  for (let i = 0; i < entry.cidr_rules.length; i++) {
    let c = entry.cidr_rules[i]
    if (c.family !== parsed_client.family)
      continue
    if (c.rule.expires_at !== null && c.rule.expires_at <= now_ms)
      continue
    if (rule_type && c.rule.rule_type !== rule_type)
      continue
    if ((parsed_client.value & c.mask) === c.network_int)
      return c.rule
  }

  //Return statement
  return null
}


/**
 * Flushes all batched hit counts to SQLite and clears the in-memory IP guard cache.
 *
 * @returns {void}
 */
export function flushAndResetIpGuardCache (): void {
  //Function body
  if (hit_flush_timer) {
    clearTimeout(hit_flush_timer)
    hit_flush_timer = null
  }
  flushPendingHitsToDisk()
  guard_caches.clear()
}


/**
 * Flushes accumulated blocked-request counters into SQLite `ip_rules`.
 *
 * @returns {void}
 */
function flushPendingHitsToDisk (): void {
  //Function body
  guard_caches.forEach((arg0_entry) => {
    if (arg0_entry.pending_hits.size === 0)
      return
    try {
      let cfg = loadServerAuthConfig(arg0_entry.config_dir, arg0_entry.root_dir)
      let db = getOrInitAuthDatabase(arg0_entry.root_dir, cfg)
      let stmt = db.prepare(`
        UPDATE ip_rules
        SET hit_count = hit_count + ?, last_hit_at = ?
        WHERE id = ?
      `)
      arg0_entry.pending_hits.forEach((arg0_info, arg1_id) => {
        stmt.run(arg0_info.count, arg0_info.last_hit_at, arg1_id)
      })
      arg0_entry.pending_hits.clear()
    } catch (arg0_err) {
      console.error('[SecurityIpGuard] Failed flushing IP hit counters:', arg0_err)
    }
  })
}


/**
 * Returns (or lazily reloads) the in-memory IP rule index for a store root.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 *
 * @returns {GuardCacheEntry}
 */
function getOrLoadGuardCache (arg0_root_dir: string, arg1_config_dir: string): GuardCacheEntry {
  //Convert from parameters
  let config_dir = path.resolve(arg1_config_dir)
  let root_dir = path.resolve(arg0_root_dir)

  //Declare local instance variables
  let cache_key = `${root_dir}::${config_dir}`
  let existing = guard_caches.get(cache_key)
  let now_ms = Date.now()

  //Function body
  if (existing && (now_ms - existing.loaded_at_ms) < CACHE_REFRESH_MS)
    return existing

  let cfg = loadServerAuthConfig(config_dir, root_dir)
  let db = getOrInitAuthDatabase(root_dir, cfg)
  let active_rules = listIpRules(db, { include_expired: false })
  let cidr_rules: CachedCidrRule[] = []
  let exact_rules = new Map<string, StoredIpRule>()

  for (let i = 0; i < active_rules.length; i++) {
    let r = active_rules[i]
    let parsed = parseIpOrCidrPattern(r.ip_pattern)
    if (!parsed)
      continue
    if (!parsed.is_cidr) {
      exact_rules.set(parsed.canonical, r)
    } else {
      let bits = (parsed.family === 4) ? 32 : 128
      let shift = BigInt(bits - parsed.prefix_len)
      let full_mask = (1n << BigInt(bits)) - 1n
      let mask = (parsed.prefix_len === 0) ? 0n : ((full_mask >> shift) << shift)
      cidr_rules.push({
        family: parsed.family,
        mask: mask,
        network_int: parsed.network_int & mask,
        rule: r,
      })
    }
  }

  let next_entry: GuardCacheEntry = {
    cidr_rules: cidr_rules,
    config_dir: config_dir,
    exact_rules: exact_rules,
    loaded_at_ms: now_ms,
    pending_hits: existing ? existing.pending_hits : new Map(),
    root_dir: root_dir,
  }
  guard_caches.set(cache_key, next_entry)

  //Return statement
  return next_entry
}


/**
 * Invalidates the in-memory IP rule cache so newly created or lifted bans/delistings
 * apply instantaneously on the very next request.
 *
 * @returns {void}
 */
export function invalidateIpGuardCache (): void {
  //Function body
  flushPendingHitsToDisk()
  guard_caches.clear()
}


/**
 * Checks whether an IP address or CIDR pattern represents loopback (`127.0.0.0/8` or `::1`)
 * so administrators cannot accidentally lock out local server health checks or localhost access.
 *
 * @param {string} arg0_pattern
 *
 * @returns {boolean}
 */
export function isLoopbackIpPattern (arg0_pattern: string): boolean {
  //Convert from parameters
  let pattern = arg0_pattern

  //Declare local instance variables
  let parsed = parseIpOrCidrPattern(pattern)

  //Guard clauses
  if (!parsed)
    return false

  //Function body
  if (parsed.family === 4) {
    let loopback_v4 = parseSingleIpToBigInt('127.0.0.1')!
    let shift = BigInt(32 - parsed.prefix_len)
    let mask = (parsed.prefix_len === 0) ? 0n : (((1n << 32n) - 1n) >> shift) << shift
    return (loopback_v4.value & mask) === (parsed.network_int & mask)
  }

  let loopback_v6 = parseSingleIpToBigInt('::1')!
  let shift6 = BigInt(128 - parsed.prefix_len)
  let mask6 = (parsed.prefix_len === 0) ? 0n : (((1n << 128n) - 1n) >> shift6) << shift6

  //Return statement
  return (loopback_v6.value & mask6) === (parsed.network_int & mask6)
}


/**
 * Checks whether a single client IP falls inside a parsed IP/CIDR pattern (used to prevent
 * admins from accidentally banning their own current IP address).
 *
 * @param {string} arg0_client_ip
 * @param {string} arg1_pattern
 *
 * @returns {boolean}
 */
export function doesIpMatchPattern (arg0_client_ip: string, arg1_pattern: string): boolean {
  //Convert from parameters
  let client_ip = normaliseClientIp(arg0_client_ip)
  let pattern = arg1_pattern

  //Declare local instance variables
  let parsed_client = parseSingleIpToBigInt(client_ip)
  let parsed_pat = parseIpOrCidrPattern(pattern)

  //Guard clauses
  if (!parsed_client || !parsed_pat || parsed_client.family !== parsed_pat.family)
    return false

  //Function body
  let bits = (parsed_pat.family === 4) ? 32 : 128
  let shift = BigInt(bits - parsed_pat.prefix_len)
  let mask = (parsed_pat.prefix_len === 0) ? 0n : (((1n << BigInt(bits)) - 1n) >> shift) << shift

  //Return statement
  return (parsed_client.value & mask) === (parsed_pat.network_int & mask)
}


/**
 * Normalises a raw socket/proxy IP address (stripping IPv6 zone IDs and IPv4-mapped prefixes).
 *
 * @param {string} arg0_raw_ip
 *
 * @returns {string}
 */
export function normaliseClientIp (arg0_raw_ip: string): string {
  //Convert from parameters
  let raw = String(arg0_raw_ip || '').trim()

  //Guard clauses
  if (!raw)
    return ''

  //Function body
  //Strip optional brackets `[::1]` and zone suffix `%eth0`
  if (raw.startsWith('[') && raw.includes(']'))
    raw = raw.slice(1, raw.indexOf(']'))
  let pct_idx = raw.indexOf('%')
  if (pct_idx > 0)
    raw = raw.slice(0, pct_idx)

  let lower = raw.toLowerCase()
  if (lower.startsWith('::ffff:')) {
    let v4_part = lower.slice(7)
    if (net.isIPv4(v4_part))
      return v4_part
  }

  //Return statement
  return net.isIP(lower) ? lower : ''
}


/**
 * Parses and validates an IPv4/IPv6 address or CIDR notation (e.g. `203.0.113.4` or `203.0.113.0/24`).
 *
 * @param {string} arg0_raw_pattern
 *
 * @returns {ParsedIpPattern | null}
 */
export function parseIpOrCidrPattern (arg0_raw_pattern: string): ParsedIpPattern | null {
  //Convert from parameters
  let raw = String(arg0_raw_pattern || '').trim()

  //Guard clauses
  if (!raw || raw.length > 64)
    return null

  //Declare local instance variables
  let slash_idx = raw.indexOf('/')
  let ip_part = (slash_idx >= 0) ? raw.slice(0, slash_idx).trim() : raw
  let prefix_part = (slash_idx >= 0) ? raw.slice(slash_idx + 1).trim() : null
  let norm_ip = normaliseClientIp(ip_part)

  if (!norm_ip)
    return null

  let parsed = parseSingleIpToBigInt(norm_ip)
  if (!parsed)
    return null

  //Function body
  let max_prefix = (parsed.family === 4) ? 32 : 128
  if (prefix_part === null) {
    return {
      canonical: norm_ip,
      family: parsed.family,
      is_cidr: false,
      network_int: parsed.value,
      prefix_len: max_prefix,
    }
  }

  if (!/^\d{1,3}$/.test(prefix_part))
    return null
  let prefix_len = parseInt(prefix_part, 10)
  //Disallow /0 blanket global blocks to prevent accidental total site lockout
  let min_prefix = (parsed.family === 4) ? 8 : 16
  if (!Number.isFinite(prefix_len) || prefix_len < min_prefix || prefix_len > max_prefix)
    return null

  let shift = BigInt(max_prefix - prefix_len)
  let mask = (((1n << BigInt(max_prefix)) - 1n) >> shift) << shift

  //Return statement
  return {
    canonical: `${norm_ip}/${prefix_len}`,
    family: parsed.family,
    is_cidr: prefix_len < max_prefix,
    network_int: parsed.value & mask,
    prefix_len: prefix_len,
  }
}


/**
 * Converts a validated IPv4 or IPv6 string into a BigInt for exact CIDR bitmask matching.
 *
 * @param {string} arg0_ip
 *
 * @returns {{ family: 4 | 6; value: bigint } | null}
 */
function parseSingleIpToBigInt (arg0_ip: string): { family: 4 | 6; value: bigint } | null {
  //Convert from parameters
  let ip = arg0_ip

  //Function body
  let fam = net.isIP(ip)
  if (fam === 4) {
    let octets = ip.split('.')
    if (octets.length !== 4)
      return null
    let val = 0n
    for (let i = 0; i < 4; i++)
      val = (val << 8n) | BigInt(parseInt(octets[i], 10) & 0xff)
    return { family: 4, value: val }
  }

  if (fam === 6) {
    let halves = ip.split('::')
    if (halves.length > 2)
      return null
    let left = halves[0] ? halves[0].split(':') : []
    let right = (halves.length === 2 && halves[1]) ? halves[1].split(':') : []
    let missing = 8 - (left.length + right.length)
    if (missing < 0)
      return null
    let groups: string[] = [...left]
    for (let i = 0; i < missing; i++)
      groups.push('0')
    for (let i = 0; i < right.length; i++)
      groups.push(right[i])
    if (groups.length !== 8)
      return null
    let val = 0n
    for (let i = 0; i < 8; i++)
      val = (val << 16n) | BigInt(parseInt(groups[i], 16) & 0xffff)
    return { family: 6, value: val }
  }

  //Return statement
  return null
}


/**
 * Records a blocked-request hit against an IP rule in RAM and schedules batched SQLite flush.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_rule_id
 *
 * @returns {void}
 */
export function recordIpRuleHit (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_rule_id: string
): void {
  //Convert from parameters
  let config_dir = path.resolve(arg1_config_dir)
  let root_dir = path.resolve(arg0_root_dir)
  let rule_id = arg2_rule_id

  //Declare local instance variables
  let cache_key = `${root_dir}::${config_dir}`
  let entry = guard_caches.get(cache_key)
  let now_ms = Date.now()

  //Guard clauses
  if (!entry)
    return

  //Function body
  let prev = entry.pending_hits.get(rule_id)
  if (prev) {
    prev.count += 1
    prev.last_hit_at = now_ms
  } else {
    entry.pending_hits.set(rule_id, { count: 1, last_hit_at: now_ms })
  }

  if (!hit_flush_timer) {
    hit_flush_timer = setTimeout(() => {
      hit_flush_timer = null
      flushPendingHitsToDisk()
    }, HIT_FLUSH_INTERVAL_MS)
    if (typeof hit_flush_timer.unref === 'function')
      hit_flush_timer.unref()
  }
}
