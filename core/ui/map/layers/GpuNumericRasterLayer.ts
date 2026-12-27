import { color as colorModule, Layer, picking, project32 } from '@deck.gl/core'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import { getMaterialisedRasterData, getMaterialisedRasterUint8 } from '@framework/geopng/raster_pixel_utils.ts'
import { transformValue } from '@framework/geopng/scales.ts'
import type { ColorPalette, DecodedRaster, ProjectionType, ScaleType } from '@framework/geopng/types.ts'
import { unpackLandMaskToU8, type LandMaskData } from '@framework/raster/land_mask_client.ts'
import type { CategoricalLegendEntry } from '@server/layer_parser.ts'
import {
  beginGpuStreamingTarget,
  buildCategoricalRgbaLut,
  buildCountryMaskRgba,
  getCachedPaletteRgbaLut,
  getCachedRowAreaF32,
  getOrCreateDoubleBufferPair,
  isGpuStreamingTargetValid,
  isGpuTextureAlive,
  markGpuTextureDisplayed,
  registerGpuRasterDevice,
  unregisterGpuRasterDevice,
  uploadGpuStripe,
} from './gpu_raster_helpers.ts'
import { TesselatedBitmapLayer, type TesselatedBitmapLayerProps } from './TesselatedBitmapLayer.ts'

let TEXTURE_USAGE_SAMPLE_COPY_DST = 0x04 | 0x02 //Texture.SAMPLE | Texture.COPY_DST
let MAX_GPU_BREAKS = 32

let bitmap_uniforms_module = {
  fs: `\
layout(std140) uniform bitmapUniforms {
  vec4 bounds;
  float coordinateConversion;
  float desaturate;
  vec3 tintColor;
  vec4 transparentColor;
} bitmap;
`,
  name: 'bitmap',
  uniformTypes: {
    bounds: 'vec4<f32>',
    coordinateConversion: 'f32',
    desaturate: 'f32',
    tintColor: 'vec3<f32>',
    transparentColor: 'vec4<f32>',
  },
  vs: `\
layout(std140) uniform bitmapUniforms {
  vec4 bounds;
  float coordinateConversion;
  float desaturate;
  vec3 tintColor;
  vec4 transparentColor;
} bitmap;
`,
}

let numeric_raster_uniforms_module = {
  fs: `\
layout(std140) uniform numericRasterUniforms {
  vec4 breaks0;
  vec4 breaks1;
  vec4 breaks2;
  vec4 breaks3;
  vec4 breaks4;
  vec4 breaks5;
  vec4 breaks6;
  vec4 breaks7;
  vec4 params0;
  vec4 params1;
  vec4 params2;
  vec4 params3;
} numericRaster;
`,
  name: 'numericRaster',
  uniformTypes: {
    breaks0: 'vec4<f32>',
    breaks1: 'vec4<f32>',
    breaks2: 'vec4<f32>',
    breaks3: 'vec4<f32>',
    breaks4: 'vec4<f32>',
    breaks5: 'vec4<f32>',
    breaks6: 'vec4<f32>',
    breaks7: 'vec4<f32>',
    params0: 'vec4<f32>',
    params1: 'vec4<f32>',
    params2: 'vec4<f32>',
    params3: 'vec4<f32>',
  },
  vs: '',
}

let GPU_RASTER_VS = `\
#version 300 es
#define SHADER_NAME gpu-numeric-raster-vertex-shader

in vec2 texCoords;
in vec3 positions;
in vec3 positions64Low;

out vec2 vTexCoord;
out vec2 vTexPos;

const vec3 pickingColor = vec3(1.0, 0.0, 0.0);

void main(void) {
  geometry.worldPosition = positions;
  geometry.uv = texCoords;
  geometry.pickingColor = pickingColor;

  gl_Position = project_position_to_clipspace(positions, positions64Low, vec3(0.0), geometry.position);
  DECKGL_FILTER_GL_POSITION(gl_Position, geometry);

  vTexCoord = texCoords;

  if (bitmap.coordinateConversion < -0.5) {
    vTexPos = geometry.position.xy + project.commonOrigin.xy;
  } else if (bitmap.coordinateConversion > 0.5) {
    vTexPos = geometry.worldPosition.xy;
  }

  vec4 color = vec4(0.0);
  DECKGL_FILTER_COLOR(color, geometry);
}
`

let GPU_RASTER_FS = `\
#version 300 es
#define SHADER_NAME gpu-numeric-raster-fragment-shader

#ifdef GL_ES
precision highp float;
precision highp int;
#endif

uniform sampler2D bitmapTexture;
uniform sampler2D deltaTexture;
uniform sampler2D paletteLutTexture;
uniform sampler2D rowAreaTexture;
uniform sampler2D countryMaskTexture;
uniform sampler2D landMaskTexture;

in vec2 vTexCoord;
in vec2 vTexPos;

out vec4 fragColor;

const float TILE_SIZE = 512.0;
const float PI = 3.1415926536;
const float WORLD_SCALE = TILE_SIZE / PI / 2.0;
const float INV_LN10 = 0.4342944819032518;

vec2 lnglat_to_mercator(vec2 lnglat) {
  float x = lnglat.x;
  float y = clamp(lnglat.y, -89.9, 89.9);
  return vec2(
    radians(x) + PI,
    PI + log(tan(PI * 0.25 + radians(y) * 0.5))
  ) * WORLD_SCALE;
}

vec2 mercator_to_lnglat(vec2 xy) {
  xy /= WORLD_SCALE;
  return degrees(vec2(
    xy.x - PI,
    atan(exp(xy.y - PI)) * 2.0 - PI * 0.5
  ));
}

vec2 getUV(vec2 pos) {
  return vec2(
    (pos.x - bitmap.bounds[0]) / (bitmap.bounds[2] - bitmap.bounds[0]),
    (pos.y - bitmap.bounds[3]) / (bitmap.bounds[1] - bitmap.bounds[3])
  );
}

vec3 packUVsIntoRGB(vec2 uv) {
  vec2 uv8bit = floor(uv * 256.0);
  vec2 uvFraction = fract(uv * 256.0);
  vec2 uvFraction4bit = floor(uvFraction * 16.0);
  float fractions = uvFraction4bit.x + uvFraction4bit.y * 16.0;
  return vec3(uv8bit, fractions) / 255.0;
}

float getBreakVal(int idx) {
  int vecIdx = idx >> 2;
  int comp = idx & 3;
  vec4 v = vec4(0.0);
  if (vecIdx == 0) v = numericRaster.breaks0;
  else if (vecIdx == 1) v = numericRaster.breaks1;
  else if (vecIdx == 2) v = numericRaster.breaks2;
  else if (vecIdx == 3) v = numericRaster.breaks3;
  else if (vecIdx == 4) v = numericRaster.breaks4;
  else if (vecIdx == 5) v = numericRaster.breaks5;
  else if (vecIdx == 6) v = numericRaster.breaks6;
  else v = numericRaster.breaks7;

  if (comp == 0) return v.x;
  if (comp == 1) return v.y;
  if (comp == 2) return v.z;
  return v.w;
}

void main(void) {
  vec2 uv = vTexCoord;
  if (bitmap.coordinateConversion < -0.5) {
    vec2 lnglat = mercator_to_lnglat(vTexPos);
    uv = getUV(lnglat);
  } else if (bitmap.coordinateConversion > 0.5) {
    vec2 commonPos = lnglat_to_mercator(vTexPos);
    uv = getUV(commonPos);
  }

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    discard;
  }

  //Optional Countries Mode polygon mask
  if (numericRaster.params2.y > 0.5) {
    float maskAlpha = texture(countryMaskTexture, uv).a;
    if (maskAlpha < 0.5) {
      discard;
    }
  }

  float val = texture(bitmapTexture, uv).r;
  if (numericRaster.params3.y > 1.5) {
    vec2 dRg = texture(deltaTexture, uv).rg;
    float dU16 = floor(dRg.r * 255.0 + 0.5) * 256.0 + floor(dRg.g * 255.0 + 0.5);
    float dS16 = dU16 >= 32768.0 ? (dU16 - 65536.0) : dU16;
    val = val + dS16;
  } else if (numericRaster.params3.y > 0.5) {
    val = floor(val * 255.0 + 0.5);
  }
  uint rawBits = floatBitsToUint(val);
  bool isNonFinite = (rawBits & 0x7f800000u) == 0x7f800000u;

  float renderMode = numericRaster.params0.x;
  vec4 mappedColor = vec4(0.0);

  if (renderMode > 1.5) {
    //Mode 2: Hollinger Land Surface tri-phase (>0 Land, <0 Glacier, 0/NaN Sea) with WGS84 cell-area coastal blend
    vec3 seaRgb = vec3(37.0, 47.0, 84.0);
    vec3 landRgb = vec3(174.0, 255.0, 176.0);
    vec3 iceRgb = vec3(255.0, 255.0, 225.0);
    bool hasFilter = numericRaster.params2.z > 0.5;
    int phaseMask = int(floor(numericRaster.params2.w + 0.5));
    float nonLandOp = clamp(numericRaster.params3.z, 0.0, 1.0);
    float landOp = clamp(numericRaster.params3.w, 0.0, 1.0);

    if (isNonFinite || val == 0.0) {
      int seaVis = hasFilter ? (phaseMask & 3) : 2;
      float a = seaVis == 0 ? 0.0 : (seaVis == 1 ? ((55.0 / 255.0) * nonLandOp) : nonLandOp);
      mappedColor = vec4(seaRgb / 255.0, a);
    } else {
      float cellArea = texture(rowAreaTexture, vec2(0.5, uv.y)).r;
      float invArea = cellArea > 0.0 ? (1.0 / cellArea) : 0.0;
      if (val > 0.0) {
        float frac = min(1.0, val * invArea);
        vec3 rgb = floor(seaRgb + frac * (landRgb - seaRgb) + 0.5) / 255.0;
        float baseA = mix(nonLandOp, landOp, frac);
        int landVis = hasFilter ? ((phaseMask >> 2) & 3) : 2;
        float a = landVis == 0 ? 0.0 : (landVis == 1 ? ((55.0 / 255.0) * baseA) : baseA);
        mappedColor = vec4(rgb, a);
      } else {
        float frac = min(1.0, (-val) * invArea);
        vec3 rgb = floor(seaRgb + frac * (iceRgb - seaRgb) + 0.5) / 255.0;
        float baseA = mix(nonLandOp, landOp, frac);
        int iceVis = hasFilter ? ((phaseMask >> 4) & 3) : 2;
        float a = iceVis == 0 ? 0.0 : (iceVis == 1 ? ((55.0 / 255.0) * baseA) : baseA);
        mappedColor = vec4(rgb, a);
      }
    }
  } else if (renderMode > 0.5) {
    //Mode 1: Discrete categorical uint32 ID lookup via 256-entry RGBA8 LUT (alpha pre-encodes isolation dimming)
    if (isNonFinite) {
      discard;
    }
    int cid = clamp(int(floor(val + 0.5)), 0, 255);
    mappedColor = texelFetch(paletteLutTexture, ivec2(cid, 0), 0);
  } else {
    //Mode 0: Continuous scientific raster (linear, pseudo-log, or custom breaks)
    if (isNonFinite) {
      discard;
    }
    float clipMin = numericRaster.params1.y;
    float clipMax = numericRaster.params1.z;
    float hasClipMin = numericRaster.params1.w;
    float hasClipMax = numericRaster.params2.x;
    if ((hasClipMin > 0.5 && val < clipMin) || (hasClipMax > 0.5 && val > clipMax)) {
      discard;
    }

    float scaleMode = numericRaster.params0.y;
    float norm = 0.0;

    if (scaleMode < 0.5) {
      //Linear fast path
      norm = (val - numericRaster.params0.z) * numericRaster.params0.w;
    } else if (scaleMode < 1.5) {
      //Pseudo-log: asinh(val / (2 * sigma)) / ln(10)
      float tVal = asinh(val * numericRaster.params1.x) * INV_LN10;
      norm = (tVal - numericRaster.params0.z) * numericRaster.params0.w;
    } else {
      //Custom sorted breaks (piecewise linear segment interpolation)
      int numSeg = int(numericRaster.params3.x + 0.5);
      float firstB = getBreakVal(0);
      float lastB = getBreakVal(numSeg);
      if (val <= firstB) {
        norm = 0.0;
      } else if (val >= lastB) {
        norm = 1.0;
      } else {
        int seg = 0;
        for (int i = 0; i < 31; i++) {
          if (i >= numSeg - 1) break;
          if (val >= getBreakVal(i + 1)) {
            seg = i + 1;
          } else {
            break;
          }
        }
        float segMin = getBreakVal(seg);
        float segMax = getBreakVal(seg + 1);
        float segT = (segMax - segMin) > 0.0 ? ((val - segMin) / (segMax - segMin)) : 0.0;
        norm = (float(seg) + segT) / float(numSeg);
      }
    }

    norm = clamp(norm, 0.0, 1.0);
    int lutIdx = clamp(int(floor(norm * 255.0)), 0, 255);
    mappedColor = texelFetch(paletteLutTexture, ivec2(lutIdx, 0), 0);
    if (numericRaster.params3.w > 0.5) {
      float isLand = texture(landMaskTexture, uv).r;
      float nonLandOp = clamp(numericRaster.params3.z, 0.0, 1.0);
      mappedColor.a *= mix(nonLandOp, 1.0, isLand);
    }
  }

  fragColor = vec4(mappedColor.rgb, mappedColor.a * layer.opacity);

  geometry.uv = uv;
  DECKGL_FILTER_COLOR(fragColor, geometry);

  if (bool(picking.isActive) && !bool(picking.isAttribute)) {
    fragColor.rgb = packUVsIntoRGB(uv);
    fragColor.a = 1.0;
  }
}
`

export interface GpuNumericRasterLayerProps extends TesselatedBitmapLayerProps {
  activeCountries?: CountryFeature[] | null
  breaks?: number[]
  categories?: CategoricalLegendEntry[]
  clipMax?: boolean
  colorPalette?: ColorPalette
  excludedCategoryIds?: number[]
  gpuSlotId?: string
  invertPalette?: boolean
  isolatedCategoryIds?: number[]
  landMask?: LandMaskData | null
  landOpacity?: number
  legendType?: string
  logSigma?: number
  midpoint?: number
  nonLandOpacity?: number
  projection?: ProjectionType
  raster?: DecodedRaster | null
  scaleType?: ScaleType
}


/**
 * WebGL2 GPU-accelerated numeric raster layer that uploads raw Float32Array or R8UNORM data directly to GPU textures
 * and evaluates continuous (linear, pseudo-log, custom breaks), categorical, and tri-phase land surface colourmapping
 * in the fragment shader without CPU pixel loops or 2D canvas allocations.
 */
export class GpuNumericRasterLayer extends TesselatedBitmapLayer {
  static layerName = 'GpuNumericRasterLayer'
  static defaultProps = {
    ...TesselatedBitmapLayer.defaultProps,
    activeCountries: { compare: false, type: 'object', value: null },
    breaks: { compare: false, type: 'array', value: [] },
    categories: { compare: false, type: 'array', value: [] },
    clipMax: false,
    colorPalette: 'Plasma',
    excludedCategoryIds: { compare: false, type: 'array', value: [] },
    gpuSlotId: 'default',
    invertPalette: false,
    isolatedCategoryIds: { compare: false, type: 'array', value: [] },
    landMask: { compare: false, type: 'object', value: null },
    landOpacity: 1.0,
    legendType: '',
    logSigma: 1.0,
    midpoint: undefined,
    nonLandOpacity: 1.0,
    raster: { compare: false, type: 'object', value: null },
    scaleType: 'pseudo-log',
  }

  /**
   * Returns custom WebGL2 shaders and uniform modules for GPU numeric colourmapping.
   *
   * @returns {any}
   */
  getShaders (): any {
    //Return statement
    return Layer.prototype.getShaders.call(this, {
      fs: GPU_RASTER_FS,
      modules: [colorModule, project32, picking, bitmap_uniforms_module, numeric_raster_uniforms_module],
      vs: GPU_RASTER_VS,
    })
  }

  /**
   * Initialises persistent GPU texture slots and dummy 1x1 textures for optional channels.
   *
   * @returns {void}
   */
  initializeState (): void {
    //Function body
    super.initializeState()
    let device = this.context.device
    let device_owner = {}
    registerGpuRasterDevice(device, device_owner)
    //Preallocate the 4320x2160 R32F double-buffer pair once on boot so the first 4K raster load pays 0 ms texStorage2D cost
    getOrCreateDoubleBufferPair(device, 4320, 2160, 'r32float')

    let dummy_f32 = device.createTexture({
      data: new Float32Array([1.0]),
      dimension: '2d',
      format: 'r32float',
      height: 1,
      mipLevels: 1,
      sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest' },
      usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
      width: 1,
    })
    let dummy_rg8 = device.createTexture({
      data: new Uint8Array([0, 0]),
      dimension: '2d',
      format: 'rg8unorm',
      height: 1,
      mipLevels: 1,
      sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest' },
      usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
      width: 1,
    })
    let dummy_white = device.createTexture({
      data: new Uint8Array([255, 255, 255, 255]),
      dimension: '2d',
      format: 'rgba8unorm',
      height: 1,
      mipLevels: 1,
      sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest' },
      usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
      width: 1,
    })
    let palette_tex = device.createTexture({
      data: getCachedPaletteRgbaLut('Plasma', false),
      dimension: '2d',
      format: 'rgba8unorm',
      height: 1,
      mipLevels: 1,
      sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest' },
      usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
      width: 256,
    })

    let pool = new Map<string, any>()

    this.setState({
      activeDeltaTexture: null,
      activeHasDelta: false,
      activeNumericTexture: null,
      activeTextureIsUnormU8: false,
      countryMaskSig: '',
      countryMaskTexture: null,
      deltaBaseTexture: null,
      deltaBaseToken: null,
      dummyF32Texture: dummy_f32,
      dummyRg8Texture: dummy_rg8,
      dummyWhiteTexture: dummy_white,
      gpuDeviceOwner: device_owner,
      landMaskKey: '',
      landMaskScratch: null,
      landMaskTexture: null,
      lastRasterData: null,
      lastRasterToken: null,
      lutSig: '',
      numericTexturePool: pool,
      paletteLutTexture: palette_tex,
      rowAreaKey: '',
      rowAreaTexture: null,
      shaderWarmed: false,
    })
  }

  /**
   * Synchronises R32F numeric raster texture, palette LUT texture, WGS84 row-area texture, and country mask texture.
   *
   * @param {any} arg0_params
   *
   * @returns {void}
   */
  updateState (arg0_params: any): void {
    //Convert from parameters
    let params = arg0_params
    let props = params.props as GpuNumericRasterLayerProps

    //Function body
    super.updateState(params)

    let device = this.context.device
    let gpu_slot_id = (props.gpuSlotId && props.gpuSlotId.length > 0) ? props.gpuSlotId : 'default'
    let raster = props.raster
    let state = this.state as any

    //1. Bind pre-uploaded streaming texture directly (0 ms, never touches lazy raster.data!) or upload into back-buffer
    if (raster && raster.width > 0 && raster.height > 0) {
      if (raster.deltaBaseRaster) {
        //Fast GPU-delta path (e.g. Elevation = static 1950 base R32F uploaded ONCE + lightweight RG8 Int16 delta per year)
        let base_r = raster.deltaBaseRaster
        let base_alive = isGpuTextureAlive(state.deltaBaseTexture, device)
        if (!base_alive || state.deltaBaseToken !== base_r) {
          state.deltaBaseTexture?.destroy?.()
          let base_tex = device.createTexture({
            dimension: '2d',
            format: 'r32float',
            height: base_r.height,
            mipLevels: 1,
            sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest' },
            usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
            width: base_r.width,
          })
          let gl = (device as any).gl
          if (gl && base_tex.handle) {
            let fake_target = { format: 'r32float' as const, gl, height: base_r.height, is_u8: false, texture: base_tex, upload_token: 0, width: base_r.width }
            if (base_r.stripeViews && base_r.stripeViews.length > 0) {
              for (let s = 0; s < base_r.stripeViews.length; s++) {
                let sv = base_r.stripeViews[s]
                if (sv && sv.f32)
                  uploadGpuStripe(fake_target, sv.y0, sv.rows, sv.f32)
              }
            } else if (base_r.data) {
              uploadGpuStripe(fake_target, 0, base_r.height, base_r.data)
            }
          }
          state.deltaBaseTexture = base_tex
          state.deltaBaseToken = base_r
        }
        state.activeNumericTexture = state.deltaBaseTexture
        state.activeTextureIsUnormU8 = false

        if (raster.deltaIsIdentity) {
          state.activeHasDelta = false
          state.activeDeltaTexture = null
          state.lastRasterToken = raster
          state.lastRasterData = null
        } else {
          let delta_slot = `${gpu_slot_id}:delta`
          let is_same_delta = raster === state.lastRasterToken && isGpuTextureAlive(state.activeDeltaTexture, device)
          if (!is_same_delta) {
            let has_pre_delta = Boolean(
              raster.gpuPreUploadedTexture &&
              isGpuStreamingTargetValid(raster.gpuPreUploadedTexture, raster.gpuUploadToken)
            )
            if (has_pre_delta) {
              state.activeDeltaTexture = raster.gpuPreUploadedTexture
              state.activeHasDelta = true
              state.lastRasterToken = raster
              state.lastRasterData = null
              markGpuTextureDisplayed(raster.gpuPreUploadedTexture, delta_slot)
            } else {
              let target = beginGpuStreamingTarget(raster.width, raster.height, 'rg8unorm', delta_slot)
              if (target) {
                if (raster.deltaStripeViews && raster.deltaStripeViews.length > 0) {
                  for (let s = 0; s < raster.deltaStripeViews.length; s++) {
                    let sv = raster.deltaStripeViews[s]
                    if (sv && sv.rg8)
                      uploadGpuStripe(target, sv.y0, sv.rows, sv.rg8)
                  }
                } else if (raster.deltaRg8Data) {
                  uploadGpuStripe(target, 0, raster.height, raster.deltaRg8Data)
                }
                raster.gpuPreUploadedTexture = target.texture
                raster.gpuUploadToken = target.upload_token
                state.activeDeltaTexture = target.texture
                state.activeHasDelta = true
                state.lastRasterToken = raster
                state.lastRasterData = null
                markGpuTextureDisplayed(target.texture, delta_slot)
              }
            }
          }
        }
      } else {
      state.activeHasDelta = false
      state.activeDeltaTexture = null
      let has_preuploaded = Boolean(
        raster.gpuPreUploadedTexture &&
        isGpuStreamingTargetValid(raster.gpuPreUploadedTexture, raster.gpuUploadToken)
      )

      if (has_preuploaded) {
        state.activeNumericTexture = raster.gpuPreUploadedTexture
        state.activeTextureIsUnormU8 = raster.gpuTextureFormat === 'r8unorm'
        state.lastRasterToken = raster
        state.lastRasterData = null
        markGpuTextureDisplayed(raster.gpuPreUploadedTexture, gpu_slot_id)
      } else {
        let active_tex_valid = Boolean(
          isGpuTextureAlive(state.activeNumericTexture, device) &&
          (!raster.gpuPreUploadedTexture ||
            state.activeNumericTexture !== raster.gpuPreUploadedTexture ||
            isGpuStreamingTargetValid(state.activeNumericTexture, raster.gpuUploadToken))
        )
        let is_same_raster = raster === state.lastRasterToken && active_tex_valid
        if (!is_same_raster) {
          let has_u8_stripes = Boolean(raster.stripeViews && raster.stripeViews.length > 0)
          let mat_u8 = has_u8_stripes ? null : getMaterialisedRasterUint8(raster)
          let is_u8_tex = raster.gpuTextureFormat === 'r8unorm' && Boolean(has_u8_stripes || mat_u8)
          let target = beginGpuStreamingTarget(raster.width, raster.height, is_u8_tex, gpu_slot_id)
          if (target) {
            if (is_u8_tex) {
              if (has_u8_stripes && raster.stripeViews) {
                for (let s = 0; s < raster.stripeViews.length; s++) {
                  let sv = raster.stripeViews[s]
                  if (sv && sv.u8)
                    uploadGpuStripe(target, sv.y0, sv.rows, sv.u8)
                }
              } else if (mat_u8) {
                uploadGpuStripe(target, 0, raster.height, mat_u8)
              }
            } else if (raster.stripeViews && raster.stripeViews.length > 0) {
              for (let s = 0; s < raster.stripeViews.length; s++) {
                let sv = raster.stripeViews[s]
                if (sv && sv.f32)
                  uploadGpuStripe(target, sv.y0, sv.rows, sv.f32)
              }
            } else {
              let fallback_f32 = getMaterialisedRasterData(raster) || raster.data
              if (fallback_f32)
                uploadGpuStripe(target, 0, raster.height, fallback_f32)
            }
            raster.gpuPreUploadedTexture = target.texture
            raster.gpuUploadToken = target.upload_token
            state.activeNumericTexture = target.texture
            state.activeTextureIsUnormU8 = is_u8_tex
            state.lastRasterToken = raster
            state.lastRasterData = null
            markGpuTextureDisplayed(target.texture, gpu_slot_id)
          } else if (raster.data) {
            let dim_key = `${raster.width}x${raster.height}`
            let pool: Map<string, any> = state.numericTexturePool
            let tex = pool.get(dim_key)
            if (tex && !isGpuTextureAlive(tex, device)) {
              pool.delete(dim_key)
              tex = null
            }
            if (!tex) {
              if (pool.size >= 2) {
                let oldest_k = pool.keys().next().value
                if (oldest_k !== undefined) {
                  let old_tex = pool.get(oldest_k)
                  pool.delete(oldest_k)
                  old_tex?.destroy?.()
                }
              }
              tex = device.createTexture({
                data: raster.data,
                dimension: '2d',
                format: 'r32float',
                height: raster.height,
                mipLevels: 1,
                sampler: {
                  addressModeU: 'clamp-to-edge',
                  addressModeV: 'clamp-to-edge',
                  magFilter: 'nearest',
                  minFilter: 'nearest',
                },
                usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
                width: raster.width,
              })
              pool.set(dim_key, tex)
            } else {
              tex.copyImageData({
                data: raster.data,
                height: raster.height,
                width: raster.width,
              })
            }
            state.activeNumericTexture = tex
            state.activeTextureIsUnormU8 = false
            state.lastRasterData = raster.data
            state.lastRasterToken = raster
          }
        }
      }
      }
    } else {
      state.activeDeltaTexture = null
      state.activeHasDelta = false
      state.activeNumericTexture = null
      state.activeTextureIsUnormU8 = false
      state.lastRasterData = null
      state.lastRasterToken = null
      markGpuTextureDisplayed(null, gpu_slot_id)
    }

    //2. Update 256x1 RGBA8 palette LUT texture when palette, inversion, or categorical legend changes
    let legend_type = props.legendType || ''
    let is_categorical = legend_type === 'categorical' && Array.isArray(props.categories) && props.categories.length > 0
    let is_land_surface = legend_type === 'land_surface_triphase'

    if (is_categorical) {
      let cats = props.categories!
      let exc_ids = Array.isArray(props.excludedCategoryIds) ? props.excludedCategoryIds : []
      let iso_ids = Array.isArray(props.isolatedCategoryIds) ? props.isolatedCategoryIds : []
      let non_land_op = (props.nonLandOpacity !== undefined && Number.isFinite(props.nonLandOpacity))
        ? Math.max(0, Math.min(1, props.nonLandOpacity))
        : 1.0
      let exc_sig = exc_ids.length > 0 ? exc_ids.join(',') : ''
      let iso_sig = iso_ids.length > 0 ? iso_ids.join(',') : ''
      let cat_sig = `cat:${cats.length}:${cats[0]?.id ?? ''}:${cats[cats.length - 1]?.id ?? ''}:${iso_sig}:${exc_sig}:${non_land_op}`
      if (cat_sig !== state.lutSig && state.paletteLutTexture) {
        let cat_lut = buildCategoricalRgbaLut(cats, iso_ids, non_land_op, exc_ids)
        state.paletteLutTexture.copyImageData({ data: cat_lut, height: 1, width: 256 })
        state.lutSig = cat_sig
      }
    } else if (!is_land_surface) {
      let pal = (props.colorPalette || 'Plasma') as ColorPalette
      let inv = Boolean(props.invertPalette)
      let cont_sig = `cont:${pal}:${inv ? 1 : 0}`
      if (cont_sig !== state.lutSig && state.paletteLutTexture) {
        let cont_lut = getCachedPaletteRgbaLut(pal, inv)
        state.paletteLutTexture.copyImageData({ data: cont_lut, height: 1, width: 256 })
        state.lutSig = cont_sig
      }
    }

    //3. Upload 1xfullHeight WGS84 row-area R32F texture only when Land Surface tri-phase is active
    if (is_land_surface && raster) {
      let full_w = raster.fullWidth || raster.width
      let full_h = raster.fullHeight || raster.height
      let ra_key = `${full_w}x${full_h}`
      if (ra_key !== state.rowAreaKey) {
        state.rowAreaTexture?.destroy?.()
        let area_f32 = getCachedRowAreaF32(full_w, full_h)
        state.rowAreaTexture = device.createTexture({
          data: area_f32,
          dimension: '2d',
          format: 'r32float',
          height: full_h,
          mipLevels: 1,
          sampler: {
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
            magFilter: 'nearest',
            minFilter: 'nearest',
          },
          usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
          width: 1,
        })
        state.rowAreaKey = ra_key
      }
    }

    //4. Update optional Countries Mode polygon mask texture only when selected country set changes
    let active_countries = props.activeCountries
    if (active_countries && active_countries.length > 0) {
      let sig_parts: string[] = []
      for (let i = 0; i < active_countries.length; i++) {
        let c = active_countries[i]
        sig_parts.push(String(c?.id ?? c?.properties?.iso_a3 ?? c?.properties?.name ?? i))
      }
      let mask_sig = sig_parts.join('|')
      if (mask_sig !== state.countryMaskSig) {
        let mask_w = 2160
        let mask_h = 1080
        let mask_rgba = buildCountryMaskRgba(active_countries, mask_w, mask_h)
        if (!state.countryMaskTexture) {
          state.countryMaskTexture = device.createTexture({
            data: mask_rgba,
            dimension: '2d',
            format: 'rgba8unorm',
            height: mask_h,
            mipLevels: 1,
            sampler: {
              addressModeU: 'clamp-to-edge',
              addressModeV: 'clamp-to-edge',
              magFilter: 'nearest',
              minFilter: 'nearest',
            },
            usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
            width: mask_w,
          })
        } else {
          state.countryMaskTexture.copyImageData({ data: mask_rgba, height: mask_h, width: mask_w })
        }
        state.countryMaskSig = mask_sig
      }
    } else if (state.countryMaskSig !== '') {
      state.countryMaskSig = ''
    }

    //5. Upload reusable R8UNORM land mask texture for continuous layers with configured non-land opacity < 1
    let land_mask = props.landMask
    let non_land_op_state = (props.nonLandOpacity !== undefined && Number.isFinite(props.nonLandOpacity))
      ? Math.max(0, Math.min(1, props.nonLandOpacity))
      : 1.0
    if (!is_categorical && !is_land_surface && non_land_op_state < 0.999 && land_mask && land_mask.width > 0 && land_mask.height > 0) {
      let existing_alive = isGpuTextureAlive(state.landMaskTexture, device)
      if (!existing_alive || land_mask.key !== state.landMaskKey) {
        let mask_u8 = unpackLandMaskToU8(land_mask, state.landMaskScratch)
        state.landMaskScratch = mask_u8
        let needs_alloc = !existing_alive ||
          state.landMaskTexture.width !== land_mask.width ||
          state.landMaskTexture.height !== land_mask.height
        if (needs_alloc) {
          state.landMaskTexture?.destroy?.()
          state.landMaskTexture = device.createTexture({
            data: mask_u8,
            dimension: '2d',
            format: 'r8unorm',
            height: land_mask.height,
            mipLevels: 1,
            sampler: {
              addressModeU: 'clamp-to-edge',
              addressModeV: 'clamp-to-edge',
              magFilter: 'nearest',
              minFilter: 'nearest',
            },
            usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
            width: land_mask.width,
          })
        } else {
          state.landMaskTexture.copyImageData({
            data: mask_u8,
            height: land_mask.height,
            width: land_mask.width,
          })
        }
        state.landMaskKey = land_mask.key
      }
    }
  }

  /**
   * Computes UV picking metadata against rasterWidth/rasterHeight without requiring an HTMLCanvasElement image prop.
   *
   * @param {any} arg0_params
   *
   * @returns {any}
   */
  getPickingInfo (arg0_params: any): any {
    //Convert from parameters
    let params = arg0_params
    let info = params.info
    let props = this.props as GpuNumericRasterLayerProps

    //Guard clauses
    if (!info.color || !props.raster) {
      info.bitmap = null
      return info
    }

    //Declare local instance variables
    let [u, v, frac_uv] = info.color
    let h = props.raster.height
    let u_frac = (frac_uv & 0x0f)/16
    let v_frac = (frac_uv & 0xf0)/256
    let uv: [number, number] = [(u + u_frac)/256, (v + v_frac)/256]
    let w = props.raster.width

    //Function body
    info.index = 0
    info.bitmap = {
      pixel: [Math.floor(uv[0]*w), Math.floor(uv[1]*h)],
      size: { height: h, width: w },
      uv,
    }

    //Return statement
    return info
  }

  /**
   * Executes the GPU fragment shader draw call with R32F numeric data, LUT texture, and scale uniforms.
   *
   * @param {any} arg0_opts
   *
   * @returns {void}
   */
  draw (arg0_opts: any): void {
    //Convert from parameters
    let opts = arg0_opts
    let shader_module_props = opts.shaderModuleProps
    let state = this.state as any
    let props = this.props as GpuNumericRasterLayerProps

    //Guard clauses
    if (shader_module_props?.picking?.isActive && state.disablePicking)
      return
    if (!state.model)
      return
    if (!isGpuTextureAlive(state.activeNumericTexture, this.context?.device) || !props.raster) {
      //Run one invisible dummy draw on boot so ANGLE/D3D11 compiles & links the shader before first raster selection
      if (!state.shaderWarmed && !shader_module_props?.picking?.isActive && state.dummyF32Texture && state.paletteLutTexture) {
        state.shaderWarmed = true
        let warm_tex = state.dummyF32Texture
        state.model.shaderInputs.setProps({
          bitmap: {
            bitmapTexture: warm_tex,
            bounds: state.bounds,
            coordinateConversion: state.coordinateConversion,
            desaturate: 0,
            tintColor: [1, 1, 1],
            transparentColor: [0, 0, 0, 0],
          },
          numericRaster: {
            breaks0: [0, 0, 0, 0],
            breaks1: [0, 0, 0, 0],
            breaks2: [0, 0, 0, 0],
            breaks3: [0, 0, 0, 0],
            breaks4: [0, 0, 0, 0],
            breaks5: [0, 0, 0, 0],
            breaks6: [0, 0, 0, 0],
            breaks7: [0, 0, 0, 0],
            countryMaskTexture: state.dummyWhiteTexture,
            deltaTexture: state.dummyRg8Texture,
            landMaskTexture: state.dummyWhiteTexture,
            paletteLutTexture: state.paletteLutTexture,
            params0: [0, 0, 0, 1],
            params1: [1, 1e9, 0, 1],
            params2: [0, 0, 0, 0],
            params3: [0, 0, 1, 0],
            rowAreaTexture: state.dummyF32Texture,
          },
        })
        state.model.draw(this.context.renderPass)
      }
      return
    }

    //Declare local instance variables
    let breaks_raw = props.breaks || []
    let clip_max = Boolean(props.clipMax)
    let has_breaks = breaks_raw.length >= 2 && breaks_raw.length <= MAX_GPU_BREAKS
    let has_country_mask = Boolean(props.activeCountries && props.activeCountries.length > 0 && state.countryMaskTexture)
    let exc_ids = Array.isArray(props.excludedCategoryIds) ? props.excludedCategoryIds : []
    let iso_ids = Array.isArray(props.isolatedCategoryIds) ? props.isolatedCategoryIds : []
    let has_isolation = iso_ids.length > 0
    let has_filter = has_isolation || exc_ids.length > 0
    let exc_set = new Set<number>(exc_ids.map((arg0_n) => Math.trunc(arg0_n)))
    let iso_set = new Set<number>(iso_ids.map((arg0_n) => Math.trunc(arg0_n)))
    let getPhaseVis = (arg0_phase_id: number): number => {
      if (exc_set.has(arg0_phase_id))
        return 0
      if (has_isolation && !iso_set.has(arg0_phase_id))
        return 1
      return 2
    }
    let phase_mask = getPhaseVis(0) | (getPhaseVis(1) << 2) | (getPhaseVis(-1) << 4)
    let land_op = (props.landOpacity !== undefined && Number.isFinite(props.landOpacity))
      ? Math.max(0, Math.min(1, props.landOpacity))
      : 1.0
    let non_land_op = (props.nonLandOpacity !== undefined && Number.isFinite(props.nonLandOpacity))
      ? Math.max(0, Math.min(1, props.nonLandOpacity))
      : 1.0
    let legend_type = props.legendType || ''
    let log_sigma = props.logSigma ?? 1.0
    let midpoint = props.midpoint
    let model = state.model
    let render_mode = 0
    let scale_type = (props.scaleType || 'pseudo-log') as ScaleType
    let sorted_breaks = has_breaks ? [...breaks_raw].sort((arg0_a, arg1_b) => arg0_a - arg1_b) : []
    let num_segments = has_breaks ? sorted_breaks.length - 1 : 0

    //Function body
    if (legend_type === 'land_surface_triphase')
      render_mode = 2
    else if (legend_type === 'categorical' && Array.isArray(props.categories) && props.categories.length > 0)
      render_mode = 1

    let clip_min_threshold = has_breaks && num_segments > 0 ? sorted_breaks[0] : (props.minVal ?? 0)
    let clip_max_threshold = has_breaks && num_segments > 0 ? sorted_breaks[num_segments] : (props.maxVal ?? 1)
    let has_clip_min = Number.isFinite(clip_min_threshold)
    let has_clip_max = clip_max && Number.isFinite(clip_max_threshold)

    let safe_min = props.minVal ?? 0
    let safe_max = props.maxVal ?? 1
    if (midpoint === 0) {
      let abs_max = Math.max(Math.abs(safe_min), Math.abs(safe_max))
      if (abs_max === 0)
        abs_max = 1
      safe_min = -abs_max
      safe_max = abs_max
    }

    let t_min = transformValue(safe_min, scale_type, log_sigma)
    let t_max = transformValue(safe_max, scale_type, log_sigma)
    let t_range = t_max > t_min ? (t_max - t_min) : 1
    let inv_range = 1/t_range
    let safe_sigma = Math.max(0.0001, log_sigma)
    let inv_two_sigma = 1/(2*safe_sigma)

    let scale_mode = 0
    if (has_breaks && num_segments > 0)
      scale_mode = 2
    else if (scale_type === 'pseudo-log')
      scale_mode = 1

    let b_arr = new Float32Array(32)
    for (let i = 0; i < sorted_breaks.length && i < 32; i++)
      b_arr[i] = sorted_breaks[i]

    let has_land_mask = Boolean(
      render_mode === 0 &&
      non_land_op < 0.999 &&
      props.landMask &&
      isGpuTextureAlive(state.landMaskTexture, this.context?.device)
    )

    model.shaderInputs.setProps({
      bitmap: {
        bitmapTexture: state.activeNumericTexture,
        bounds: state.bounds,
        coordinateConversion: state.coordinateConversion,
        desaturate: 0,
        tintColor: [1, 1, 1],
        transparentColor: [0, 0, 0, 0],
      },
      numericRaster: {
        breaks0: [b_arr[0], b_arr[1], b_arr[2], b_arr[3]],
        breaks1: [b_arr[4], b_arr[5], b_arr[6], b_arr[7]],
        breaks2: [b_arr[8], b_arr[9], b_arr[10], b_arr[11]],
        breaks3: [b_arr[12], b_arr[13], b_arr[14], b_arr[15]],
        breaks4: [b_arr[16], b_arr[17], b_arr[18], b_arr[19]],
        breaks5: [b_arr[20], b_arr[21], b_arr[22], b_arr[23]],
        breaks6: [b_arr[24], b_arr[25], b_arr[26], b_arr[27]],
        breaks7: [b_arr[28], b_arr[29], b_arr[30], b_arr[31]],
        countryMaskTexture: has_country_mask ? state.countryMaskTexture : state.dummyWhiteTexture,
        deltaTexture: (state.activeHasDelta && isGpuTextureAlive(state.activeDeltaTexture, this.context?.device))
          ? state.activeDeltaTexture
          : state.dummyRg8Texture,
        landMaskTexture: has_land_mask ? state.landMaskTexture : state.dummyWhiteTexture,
        paletteLutTexture: state.paletteLutTexture,
        params0: [render_mode, scale_mode, t_min, inv_range],
        params1: [inv_two_sigma, has_clip_min ? clip_min_threshold : 0, has_clip_max ? clip_max_threshold : 0, has_clip_min ? 1 : 0],
        params2: [has_clip_max ? 1 : 0, has_country_mask ? 1 : 0, has_filter ? 1 : 0, has_filter ? phase_mask : 0],
        params3: [num_segments, state.activeHasDelta ? 2 : (state.activeTextureIsUnormU8 ? 1 : 0), non_land_op, render_mode === 2 ? land_op : (has_land_mask ? 1 : 0)],
        rowAreaTexture: state.rowAreaTexture || state.dummyF32Texture,
      },
    })

    model.draw(this.context.renderPass)
  }

  /**
   * Releases all pooled WebGL2 textures on layer disposal.
   *
   * @param {any} arg0_context
   *
   * @returns {void}
   */
  finalizeState (arg0_context: any): void {
    //Convert from parameters
    let state = this.state as any

    //Function body
    unregisterGpuRasterDevice(this.context?.device, state?.gpuDeviceOwner)
    if (state) {
      if (state.numericTexturePool instanceof Map) {
        state.numericTexturePool.forEach((arg0_tex: any) => arg0_tex?.destroy?.())
        state.numericTexturePool.clear()
      }
      state.paletteLutTexture?.destroy?.()
      state.rowAreaTexture?.destroy?.()
      state.countryMaskTexture?.destroy?.()
      state.deltaBaseTexture?.destroy?.()
      state.landMaskTexture?.destroy?.()
      state.landMaskScratch = null
      state.dummyF32Texture?.destroy?.()
      state.dummyRg8Texture?.destroy?.()
      state.dummyWhiteTexture?.destroy?.()
    }
    super.finalizeState(arg0_context)
  }
}
