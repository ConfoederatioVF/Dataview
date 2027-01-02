import type { CategoricalMorphPlan, MorphPlan, PhaseMorphPlan } from './spatial_transition_morph.ts'
import type { MorphWorkerOutMessage } from './morph_interpolator.worker.ts'

let MAX_MORPH_CACHE_ENTRIES = 4
let morph_plan_cache = new Map<string, MorphPlan>()
let morph_worker: Worker | null = null
let next_morph_req_id = 1
let pending_morph_requests = new Map<
  number,
  { planKey: string; reject: (err: any) => void; resolve: (plan: MorphPlan) => void }
>()
let in_flight_plan_promises = new Map<string, Promise<MorphPlan>>()

/**
 * Returns a cached morph plan by key (promoting LRU recency if present).
 *
 * @param {string} arg0_plan_key
 *
 * @returns {MorphPlan | null}
 */
export function getCachedMorphPlan (arg0_plan_key: string): MorphPlan | null {
  //Convert from parameters
  let plan_key = arg0_plan_key

  //Function body
  let existing = morph_plan_cache.get(plan_key)
  if (!existing)
    return null

  morph_plan_cache.delete(plan_key)
  morph_plan_cache.set(plan_key, existing)

  //Return statement
  return existing
}


/**
 * Stores a morph plan in the bounded LRU cache.
 *
 * @param {string} arg0_plan_key
 * @param {MorphPlan} arg1_plan
 *
 * @returns {void}
 */
function setCachedMorphPlan (arg0_plan_key: string, arg1_plan: MorphPlan): void {
  //Convert from parameters
  let plan = arg1_plan
  let plan_key = arg0_plan_key

  //Function body
  if (morph_plan_cache.has(plan_key))
    morph_plan_cache.delete(plan_key)
  morph_plan_cache.set(plan_key, plan)

  if (morph_plan_cache.size > MAX_MORPH_CACHE_ENTRIES) {
    let oldest = morph_plan_cache.keys().next().value
    if (oldest)
      morph_plan_cache.delete(oldest)
  }
}


/**
 * Clears the cached morph plans.
 *
 * @returns {void}
 */
export function clearMorphPlanCache (): void {
  morph_plan_cache.clear()
}


/**
 * Lazily initialises the morph Web Worker singleton.
 *
 * @returns {Worker}
 */
function getMorphWorker (): Worker {
  if (!morph_worker) {
    morph_worker = new Worker(new URL('./morph_interpolator.worker.ts', import.meta.url), {
      type: 'module',
    })
    morph_worker.onmessage = function (arg0_e: MessageEvent<MorphWorkerOutMessage>) {
      let msg = arg0_e.data
      let pending = pending_morph_requests.get(msg.reqId)
      if (!pending)
        return
      pending_morph_requests.delete(msg.reqId)
      in_flight_plan_promises.delete(pending.planKey)

      if (msg.type === 'MORPH_PLAN_SUCCESS') {
        setCachedMorphPlan(msg.planKey, msg.plan)
        pending.resolve(msg.plan)
      } else {
        pending.reject(new Error(msg.error))
      }
    }
    let reset_worker = function (arg0_err: any) {
      let dead_worker = morph_worker
      morph_worker = null
      if (dead_worker) {
        try {
          dead_worker.terminate()
        } catch {}
      }
      for (let [, req] of pending_morph_requests.entries()) {
        in_flight_plan_promises.delete(req.planKey)
        req.reject(arg0_err)
      }
      pending_morph_requests.clear()
    }
    morph_worker.onerror = function (arg0_err) {
      reset_worker(arg0_err)
    }
    morph_worker.onmessageerror = function (arg0_err) {
      reset_worker(arg0_err)
    }
  }

  //Return statement
  return morph_worker
}


/**
 * Requests or retrieves a cached PhaseMorphPlan off-thread for land-surface transitions.
 *
 * @param {string} arg0_plan_key
 * @param {Float32Array} arg1_left
 * @param {Float32Array} arg2_right
 * @param {number} arg3_w
 * @param {number} arg4_h
 *
 * @returns {Promise<PhaseMorphPlan>}
 */
export function buildPhaseMorphPlanAsync (
  arg0_plan_key: string,
  arg1_left: Float32Array,
  arg2_right: Float32Array,
  arg3_w: number,
  arg4_h: number
): Promise<PhaseMorphPlan> {
  //Convert from parameters
  let h = arg4_h
  let left = arg1_left
  let plan_key = arg0_plan_key
  let right = arg2_right
  let w = arg3_w

  //Guard clauses
  let cached = getCachedMorphPlan(plan_key)
  if (cached && cached.kind === 'phase_sdf')
    return Promise.resolve(cached)

  let in_flight = in_flight_plan_promises.get(plan_key)
  if (in_flight)
    return in_flight as Promise<PhaseMorphPlan>

  //Function body
  let p = new Promise<MorphPlan>((resolve, reject) => {
    let left_copy = new Float32Array(left)
    let right_copy = new Float32Array(right)
    let req_id = next_morph_req_id++
    let worker = getMorphWorker()

    pending_morph_requests.set(req_id, { planKey: plan_key, reject, resolve })
    worker.postMessage(
      {
        height: h,
        kind: 'phase_sdf',
        left: left_copy.buffer,
        planKey: plan_key,
        reqId: req_id,
        right: right_copy.buffer,
        width: w,
      },
      [left_copy.buffer, right_copy.buffer]
    )
  })
  in_flight_plan_promises.set(plan_key, p)

  //Return statement
  return p as Promise<PhaseMorphPlan>
}


/**
 * Requests or retrieves a cached CategoricalMorphPlan off-thread for categorical SDF transitions.
 *
 * @param {string} arg0_plan_key
 * @param {Float32Array} arg1_class0
 * @param {Float32Array} arg2_class1
 * @param {Float32Array} arg3_land0
 * @param {Float32Array} arg4_land1
 * @param {number} arg5_w
 * @param {number} arg6_h
 *
 * @returns {Promise<CategoricalMorphPlan>}
 */
export function buildCategoricalMorphPlanAsync (
  arg0_plan_key: string,
  arg1_class0: Float32Array,
  arg2_class1: Float32Array,
  arg3_land0: Float32Array,
  arg4_land1: Float32Array,
  arg5_w: number,
  arg6_h: number
): Promise<CategoricalMorphPlan> {
  //Convert from parameters
  let class0 = arg1_class0
  let class1 = arg2_class1
  let h = arg6_h
  let land0 = arg3_land0
  let land1 = arg4_land1
  let plan_key = arg0_plan_key
  let w = arg5_w

  //Guard clauses
  let cached = getCachedMorphPlan(plan_key)
  if (cached && cached.kind === 'categorical_sdf')
    return Promise.resolve(cached)

  let in_flight = in_flight_plan_promises.get(plan_key)
  if (in_flight)
    return in_flight as Promise<CategoricalMorphPlan>

  //Function body
  let p = new Promise<MorphPlan>((resolve, reject) => {
    let c0_copy = new Float32Array(class0)
    let c1_copy = new Float32Array(class1)
    let l0_copy = new Float32Array(land0)
    let l1_copy = new Float32Array(land1)
    let req_id = next_morph_req_id++
    let worker = getMorphWorker()

    pending_morph_requests.set(req_id, { planKey: plan_key, reject, resolve })
    worker.postMessage(
      {
        class0: c0_copy.buffer,
        class1: c1_copy.buffer,
        height: h,
        kind: 'categorical_sdf',
        land0: l0_copy.buffer,
        land1: l1_copy.buffer,
        planKey: plan_key,
        reqId: req_id,
        width: w,
      },
      [c0_copy.buffer, c1_copy.buffer, l0_copy.buffer, l1_copy.buffer]
    )
  })
  in_flight_plan_promises.set(plan_key, p)

  //Return statement
  return p as Promise<CategoricalMorphPlan>
}
