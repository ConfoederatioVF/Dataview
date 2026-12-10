export let ECHARTS_MINIMAP_SHADOW_SERIES_NAME = '__minimap_shadow__'

/**
 * Resamples an unevenly sampled `[x, y]` time series onto uniformly spaced x-coordinates so
 * ECharts `SliderZoomView` renders its `dataZoom` minimap shadow in true linear domain alignment
 * when `xAxis.type === 'value'`.
 *
 * @param {Array<[number, number]>} arg0_points
 * @param {number} [arg1_sample_count=240]
 *
 * @returns {Array<[number, number]>}
 */
export function buildUniformMinimapShadowSeries (
  arg0_points: Array<[number, number]>,
  arg1_sample_count?: number
): Array<[number, number]> {
  //Convert from parameters
  let points = arg0_points
  let sample_count = Math.max(2, Math.round(arg1_sample_count ?? 240))

  //Declare local instance variables
  let half_step: number
  let max_x: number
  let min_x: number
  let out: Array<[number, number]> = []
  let raw_idx = 0
  let seg_idx = 0
  let step: number

  //Guard clauses
  if (!Array.isArray(points) || points.length <= 1)
    return points ? points.slice() : []
  min_x = points[0][0]
  max_x = points[points.length - 1][0]
  if (!Number.isFinite(min_x) || !Number.isFinite(max_x) || max_x <= min_x)
    return points.slice()

  //Function body
  step = (max_x - min_x) / (sample_count - 1)
  half_step = step*0.5

  for (let i = 0; i < sample_count; i++) {
    let x_k = i === sample_count - 1 ? max_x : min_x + i*step
    let y_val: number

    for (; seg_idx < points.length - 2 && points[seg_idx + 1][0] < x_k; seg_idx++)
      continue

    if (i === 0) {
      y_val = points[0][1]
    } else if (i === sample_count - 1) {
      y_val = points[points.length - 1][1]
    } else {
      let bin_hi = x_k + half_step
      let bin_lo = x_k - half_step
      let bin_max = -Infinity
      let bin_single = 0
      let hit_count = 0

      for (; raw_idx < points.length && points[raw_idx][0] < bin_lo; raw_idx++)
        continue
      for (let x = raw_idx; x < points.length && points[x][0] < bin_hi; x++) {
        let pt_y = points[x][1]
        if (hit_count === 0)
          bin_single = pt_y
        if (pt_y > bin_max)
          bin_max = pt_y
        hit_count++
      }

      if (hit_count === 0) {
        let x0 = points[seg_idx][0]
        let x1 = points[seg_idx + 1][0]
        let y0 = points[seg_idx][1]
        let y1 = points[seg_idx + 1][1]
        y_val = x1 > x0 ? y0 + ((x_k - x0) / (x1 - x0))*(y1 - y0) : y0
      } else if (hit_count === 1) {
        y_val = bin_single
      } else {
        y_val = bin_max
      }
    }

    out.push([x_k, y_val])
  }

  //Return statement
  return out
}
