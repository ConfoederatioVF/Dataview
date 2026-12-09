import {
  buildCategoricalMorphPlan,
  buildPhaseMorphPlan,
  MorphPlan,
  MorphScratchBuffers,
} from './spatial_transition_morph.ts'

export type MorphWorkerInMessage =
  | {
      height: number
      kind: 'phase_sdf'
      left: ArrayBuffer
      planKey: string
      reqId: number
      right: ArrayBuffer
      width: number
    }
  | {
      class0: ArrayBuffer
      class1: ArrayBuffer
      height: number
      kind: 'categorical_sdf'
      land0: ArrayBuffer
      land1: ArrayBuffer
      planKey: string
      reqId: number
      width: number
    }

export type MorphWorkerOutMessage =
  | {
      plan: MorphPlan
      planKey: string
      reqId: number
      type: 'MORPH_PLAN_SUCCESS'
    }
  | {
      error: string
      planKey: string
      reqId: number
      type: 'MORPH_PLAN_ERROR'
    }

let scratch: MorphScratchBuffers = {}

self.onmessage = function (arg0_e: MessageEvent<MorphWorkerInMessage>) {
  //Convert from parameters
  let msg = arg0_e.data

  //Function body
  try {
    if (msg.kind === 'phase_sdf') {
      let plan = buildPhaseMorphPlan(
        new Float32Array(msg.left),
        new Float32Array(msg.right),
        msg.width,
        msg.height,
        scratch
      )
      ;(self as any).postMessage(
        {
          plan,
          planKey: msg.planKey,
          reqId: msg.reqId,
          type: 'MORPH_PLAN_SUCCESS',
        } as MorphWorkerOutMessage,
        [
          plan.active_half_w.buffer,
          plan.active_idx.buffer,
          plan.active_sharp.buffer,
          plan.active_tau.buffer,
          plan.same_diff_idx.buffer,
        ]
      )
    } else {
      let plan = buildCategoricalMorphPlan(
        new Float32Array(msg.class0),
        new Float32Array(msg.class1),
        new Float32Array(msg.land0),
        new Float32Array(msg.land1),
        msg.width,
        msg.height,
        scratch
      )
      ;(self as any).postMessage(
        {
          plan,
          planKey: msg.planKey,
          reqId: msg.reqId,
          type: 'MORPH_PLAN_SUCCESS',
        } as MorphWorkerOutMessage,
        [
          plan.active_group_key.buffer,
          plan.active_half_w.buffer,
          plan.active_idx.buffer,
          plan.active_tau.buffer,
        ]
      )
    }
  } catch (arg0_err) {
    self.postMessage({
      error: arg0_err instanceof Error ? arg0_err.message : String(arg0_err),
      planKey: msg.planKey,
      reqId: msg.reqId,
      type: 'MORPH_PLAN_ERROR',
    } as MorphWorkerOutMessage)
  }
}
