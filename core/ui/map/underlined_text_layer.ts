import { Accessor, Color } from '@deck.gl/core'
import { TextLayer, TextLayerProps, _TextBackgroundLayer as TextBackgroundLayer } from '@deck.gl/layers'
import { DECK_TEXT_FONT_SETTINGS, getDeckSafeFontRenderer } from './deck_text_font_renderer'
import { LabelDepthOrderExtension } from './layers/LabelDepthOrderExtension'

export type UnderlinedTextLayerProps<DataT = any> = TextLayerProps<DataT> & {
  enableUnderlines?: boolean
  getUnderlineColor?: Accessor<DataT, Color>
  isUnderlined?: (arg0_d: DataT) => boolean
}

let EMPTY_EXT_LIST: any[] = []
let LABEL_DEPTH_EXTENSION = new LabelDepthOrderExtension()
let depth_ext_cache = new WeakMap<any[], any[]>()
let depth_ext_default = [LABEL_DEPTH_EXTENSION]

let BG_DEPTH_PARAMS_WEBGL: any = {
  cullMode: 'none',
  depthFunc: 519,
  depthMask: true,
  depthTest: true,
  depthWriteEnabled: true,
}

let BG_DEPTH_PARAMS_WEBGPU: any = {
  cullMode: 'none',
  depthCompare: 'always',
  depthWriteEnabled: true,
}

let FG_DEPTH_PARAMS: any = {
  cullMode: 'none',
  depthCompare: 'less-equal',
  depthFunc: 515,
  depthMask: false,
  depthTest: true,
  depthWriteEnabled: false,
}

let FLAT_NO_DEPTH_PARAMS: any = {
  cullMode: 'none',
  depthCompare: 'always',
  depthMask: false,
  depthTest: false,
  depthWriteEnabled: false,
}


/**
 * Returns a referentially stable extensions array appending `LABEL_DEPTH_EXTENSION`
 * to `arg0_extensions`, preventing spurious Deck.gl shader recompilations.
 *
 * @param {any[] | undefined} arg0_extensions
 *
 * @returns {any[]}
 */
function withLabelDepthExtension (arg0_extensions?: any[]): any[] {
  //Convert from parameters
  let base_extensions = arg0_extensions

  //Guard clauses
  if (!Array.isArray(base_extensions) || base_extensions.length === 0)
    return depth_ext_default

  //Declare local instance variables
  let cached = depth_ext_cache.get(base_extensions)

  //Guard clauses
  if (cached)
    return cached

  //Function body
  let combined = base_extensions.includes(LABEL_DEPTH_EXTENSION)
    ? base_extensions
    : [...base_extensions, LABEL_DEPTH_EXTENSION]
  depth_ext_cache.set(base_extensions, combined)

  //Return statement
  return combined
}

let default_props = {
  ...TextLayer.defaultProps,
  _getFontRenderer: getDeckSafeFontRenderer,
  enableUnderlines: true,
  fontSettings: DECK_TEXT_FONT_SETTINGS,
  getUnderlineColor: { type: 'accessor', value: [255, 220, 0, 255] },
  isUnderlined: { type: 'function', value: () => false },
}

/**
 * Deck.gl TextLayer extension that natively renders typography underlines.
 * Uses font atlas bounds and TextBackgroundLayer to render continuous pixel-accurate underlines
 * for variable-width and non-monospace fonts.
 */
export class UnderlinedTextLayer<DataT = any, ExtraPropsT extends {} = {}> extends TextLayer<
  DataT,
  ExtraPropsT & UnderlinedTextLayerProps<DataT>
> {
  static defaultProps = default_props as any
  static layerName = 'UnderlinedTextLayer'

  renderLayers () {
    //Declare local instance variables
    let all_props = this.props as any
    let base_extensions: any[] = Array.isArray(all_props.extensions) ? all_props.extensions : EMPTY_EXT_LIST
    let bg_class = this.getSubLayerClass('underline', TextBackgroundLayer)
    let billboard = all_props.billboard
    let data_len = Array.isArray(all_props.data) ? all_props.data.length : (all_props.data?.length || 0)
    let font_size = this.state?.fontAtlasManager?.props?.fontSize || 64
    let get_angle = all_props.getAngle
    let get_color = all_props.getColor
    let get_pixel_offset = all_props.getPixelOffset
    let get_position = all_props.getPosition
    let get_size = all_props.getSize
    let get_underline_color = all_props.getUnderlineColor
    let has_background = Boolean(all_props.background && data_len > 0)
    let is_underlined_fn = all_props.isUnderlined
    let is_webgpu = this.context?.device?.type === 'webgpu'
    let size_max_pixels = all_props.sizeMaxPixels
    let size_min_pixels = all_props.sizeMinPixels
    let size_scale = all_props.sizeScale
    let size_units = all_props.sizeUnits
    let sublayers = super.renderLayers()
    let transitions = all_props.transitions
    let underline_layer: any
    let update_triggers = all_props.updateTriggers

    //Guard clauses
    if (!sublayers || sublayers.length === 0)
      return sublayers

    //Function body
    let depth_denom = Math.max(data_len + 2, 32)
    let depth_step = 0.48/depth_denom
    let depth_extensions = has_background ? withLabelDepthExtension(base_extensions) : base_extensions
    let bg_params = has_background
      ? (is_webgpu ? BG_DEPTH_PARAMS_WEBGPU : BG_DEPTH_PARAMS_WEBGL)
      : FLAT_NO_DEPTH_PARAMS
    let fg_params = has_background ? FG_DEPTH_PARAMS : FLAT_NO_DEPTH_PARAMS
    let get_bg_depth = (_arg0_d: any, arg1_info: { index: number }) => Math.max(-0.995, -0.50 - arg1_info.index*depth_step)
    let get_char_depth = (_arg0_d: any, arg1_info: { index: number }) => Math.max(-0.995, -0.50 - (arg1_info.index + 0.25)*depth_step)
    let get_ul_depth = (_arg0_d: any, arg1_info: { index: number }) => Math.max(-0.995, -0.50 - (arg1_info.index + 0.50)*depth_step)

    let styled_sublayers: any[] = []
    for (let i = 0; i < sublayers.length; i++) {
      let sub = sublayers[i]
      if (!sub)
        continue
      let is_bg_sub = Boolean(typeof sub.id === 'string' && sub.id.endsWith('-background'))
      let is_char_sub = Boolean(typeof sub.id === 'string' && sub.id.endsWith('-characters'))
      if (has_background && is_bg_sub && typeof sub.clone === 'function') {
        styled_sublayers.push(
          (sub as any).clone({
            extensions: depth_extensions,
            getLabelDepthOrder: get_bg_depth,
            parameters: bg_params,
            updateTriggers: {
              ...sub.props?.updateTriggers,
              getLabelDepthOrder: [data_len],
            },
          })
        )
      } else if (has_background && is_char_sub && typeof sub.clone === 'function') {
        styled_sublayers.push(
          (sub as any).clone({
            extensions: depth_extensions,
            getLabelDepthOrder: get_char_depth,
            parameters: fg_params,
            updateTriggers: {
              ...sub.props?.updateTriggers,
              getLabelDepthOrder: [data_len],
            },
          })
        )
      } else if (typeof sub.clone === 'function') {
        styled_sublayers.push(
          (sub as any).clone({
            parameters: FLAT_NO_DEPTH_PARAMS,
          })
        )
      } else {
        styled_sublayers.push(sub)
      }
    }

    if (all_props.enableUnderlines === false)
      return styled_sublayers

    if (Array.isArray(all_props.data)) {
      let has_any_underlined = false
      for (let i = 0; i < all_props.data.length; i++) {
        let item = all_props.data[i]
        let active = typeof is_underlined_fn === 'function' ? is_underlined_fn(item) : Boolean(item?.isCapital)
        if (active) {
          has_any_underlined = true
          break
        }
      }
      if (!has_any_underlined)
        return styled_sublayers
    }

    underline_layer = new bg_class(
      {
        id: 'underline',
        billboard,
        borderRadius: 0,
        extensions: depth_extensions,
        fontSize: font_size,
        getAngle: get_angle,
        getBoundingRect: (arg0_d: any, arg0_context: any) => {
          let is_active = typeof is_underlined_fn === 'function' ? is_underlined_fn(arg0_d) : Boolean(arg0_d?.isCapital)
          if (!is_active)
            return [0, 0, 0, 0]

          let full_rect = (this as any).getBoundingRect(arg0_d, arg0_context)
          if (!full_rect || full_rect[2] <= 0 || full_rect[3] <= 0)
            return [0, 0, 0, 0]

          let [x, y, width, height] = full_rect
          //A 1px crisp screen underline
          let line_thickness = Math.max(4.5, (font_size/64)*5.0)
          //Baseline of text in vertical centre alignment sits at approx y + height * 0.85
          let line_y = y + height*0.85

          return [x, line_y, width, line_thickness]
        },
        getFillColor: (arg0_d: any) => {
          let is_active = typeof is_underlined_fn === 'function' ? is_underlined_fn(arg0_d) : Boolean(arg0_d?.isCapital)
          if (!is_active)
            return [0, 0, 0, 0]

          if (typeof get_underline_color === 'function')
            return get_underline_color(arg0_d)
          if (Array.isArray(get_underline_color))
            return get_underline_color

          return typeof get_color === 'function' ? get_color(arg0_d) : (get_color || [255, 220, 0, 255])
        },
        getLabelDepthOrder: get_ul_depth,
        getLineColor: (arg0_d: any) => {
          let is_active = typeof is_underlined_fn === 'function' ? is_underlined_fn(arg0_d) : Boolean(arg0_d?.isCapital)
          if (!is_active)
            return [0, 0, 0, 0]

          if (typeof get_underline_color === 'function')
            return get_underline_color(arg0_d)
          if (Array.isArray(get_underline_color))
            return get_underline_color

          return typeof get_color === 'function' ? get_color(arg0_d) : (get_color || [255, 220, 0, 255])
        },
        getLineWidth: 0,
        getPixelOffset: get_pixel_offset,
        getPosition: get_position,
        getSize: get_size,
        padding: [0, 0, 0, 0],
        parameters: fg_params,
        pickable: false,
        sizeMaxPixels: size_max_pixels,
        sizeMinPixels: size_min_pixels,
        sizeScale: size_scale,
        sizeUnits: size_units,
        transitions: transitions && {
          getAngle: transitions.getAngle,
          getFillColor: transitions.getColor,
          getPosition: transitions.getPosition,
          getSize: transitions.getSize,
        },
      },
      this.getSubLayerProps({
        id: 'underline',
        extensions: depth_extensions,
        parameters: fg_params,
        updateTriggers: {
          getAngle: update_triggers?.getAngle,
          getBoundingRect: [
            update_triggers?.isUnderlined,
            update_triggers?.getUnderlineColor,
            update_triggers?.getText,
            update_triggers?.getSize,
            update_triggers?.getTextAnchor,
            update_triggers?.getAlignmentBaseline,
          ],
          getFillColor: update_triggers?.getUnderlineColor || update_triggers?.getColor,
          getLabelDepthOrder: [data_len],
          getLineColor: update_triggers?.getUnderlineColor || update_triggers?.getColor,
          getPixelOffset: update_triggers?.getPixelOffset,
          getPosition: update_triggers?.getPosition,
          getSize: update_triggers?.getSize,
        },
      }),
      {
        _dataDiff: all_props._dataDiff,
        autoHighlight: false,
        data: all_props.data,
      }
    )

    //Insert underline layer after character quads so it renders cleanly visible on top of background
    if (styled_sublayers.length >= 2)
      return [styled_sublayers[0], styled_sublayers[1], underline_layer]

    //Return statement
    return [...styled_sublayers, underline_layer]
  }
}
