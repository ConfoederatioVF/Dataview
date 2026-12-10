import { SolidPolygonLayer, SolidPolygonLayerProps } from '@deck.gl/layers'

export type SafeSolidPolygonLayerProps<DataT = any> = SolidPolygonLayerProps<DataT> & {
  tessellationResolution?: number
}

let default_props = {
  ...SolidPolygonLayer.defaultProps,
  tessellationResolution: 0,
}

/**
 * Deck.gl SolidPolygonLayer subclass working around an upstream Deck.gl 9.4 / luma.gl 9
 * indexed draw-count bug where `topModel.setVertexCount()` is updated without `topModel.setIndexCount()`,
 * causing `gl.drawElements` to render stale tail indices from previously larger buffers,
 * and optionally injecting a minimum `PolygonTesselator` grid subdivision resolution to avoid O(V*H) earcut freezes.
 */
export class SafeSolidPolygonLayer<DataT = any, ExtraPropsT extends {} = {}> extends SolidPolygonLayer<
  DataT,
  ExtraPropsT & SafeSolidPolygonLayerProps<DataT>
> {
  static defaultProps = default_props as any
  static layerName = 'SafeSolidPolygonLayer'

  /**
   * Injects `tessellationResolution` into the internal `PolygonTesselator` when set so complex
   * multi-hole continents are subdivided into grid tiles before `earcut` runs.
   *
   * @returns {void}
   */
  initializeState (): void {
    super.initializeState()

    //Declare local instance variables
    let tesselator = (this.state as any)?.polygonTesselator

    //Guard clause
    if (!tesselator || typeof tesselator.updateGeometry !== 'function')
      return

    let orig_update_geometry = tesselator.updateGeometry.bind(tesselator)
    tesselator.updateGeometry = (arg0_opts: any) => {
      let opts = arg0_opts || {}
      let custom_res = Number((this.props as any)?.tessellationResolution || 0)
      if (custom_res > 0) {
        let eff_res = Number(opts.resolution || 0)
        opts = {
          ...opts,
          resolution: eff_res ? Math.min(eff_res, custom_res) : custom_res,
        }
      }
      return orig_update_geometry(opts)
    }
  }

  /**
   * Synchronises `topModel` index count to `polygonTesselator.vertexCount` before drawing.
   *
   * @param {any} arg0_opts
   *
   * @returns {void}
   */
  draw (arg0_opts: any): void {
    //Convert from parameters
    let opts = arg0_opts

    //Declare local instance variables
    let polygon_tesselator = (this.state as any)?.polygonTesselator
    let top_model = (this.state as any)?.topModel

    //Function body
    if (top_model && polygon_tesselator && typeof top_model.setIndexCount === 'function')
      top_model.setIndexCount(polygon_tesselator.vertexCount || 0)

    super.draw(opts)
  }
}
