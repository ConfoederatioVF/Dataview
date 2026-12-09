import { SolidPolygonLayer, SolidPolygonLayerProps } from '@deck.gl/layers'

export type SafeSolidPolygonLayerProps<DataT = any> = SolidPolygonLayerProps<DataT>

let default_props = {
  ...SolidPolygonLayer.defaultProps,
}

/**
 * Deck.gl SolidPolygonLayer subclass working around an upstream Deck.gl 9.4 / luma.gl 9
 * indexed draw-count bug where `topModel.setVertexCount()` is updated without `topModel.setIndexCount()`,
 * causing `gl.drawElements` to render stale tail indices from previously larger buffers.
 */
export class SafeSolidPolygonLayer<DataT = any, ExtraPropsT extends {} = {}> extends SolidPolygonLayer<
  DataT,
  ExtraPropsT & SafeSolidPolygonLayerProps<DataT>
> {
  static defaultProps = default_props as any
  static layerName = 'SafeSolidPolygonLayer'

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
