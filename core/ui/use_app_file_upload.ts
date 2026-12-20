import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AppMode,
  BoundsMode,
  DataFormat,
  DecodedRaster,
} from '@framework/geopng/types.ts'
import { decodeRawGeoPngBufferAsync } from '@framework/geopng/decoder.ts'

export interface UseAppFileUploadOptions {
  active_file_name: string
  active_layer_id: string | null
  app_mode: AppMode
  data_format: DataFormat
  diff_name_a: string
  diff_name_b: string
  is_manual_raster_active?: boolean
  set_active_file_name: (arg0_name: string) => void
  set_active_layer_id: (arg0_id: string | null) => void
  set_bounds_mode: (arg0_mode: BoundsMode) => void
  set_diff_name_a: (arg0_name: string) => void
  set_diff_name_b: (arg0_name: string) => void
  set_is_manual_raster_active?: React.Dispatch<React.SetStateAction<boolean>>
  set_legend_subtitle: (arg0_sub: string) => void
  set_legend_title: (arg0_title: string) => void
  set_max_val_override: (arg0_val: string) => void
  set_min_val_override: (arg0_val: string) => void
  set_raster_a: (arg0_raster: DecodedRaster | null) => void
  set_raster_b: (arg0_raster: DecodedRaster | null) => void
  set_raster_version: React.Dispatch<React.SetStateAction<number>>
  set_raw_bytes_a: (arg0_bytes: Uint8Array | null) => void
  set_raw_bytes_b: (arg0_bytes: Uint8Array | null) => void
  t: any
}

export interface UseAppFileUploadResult {
  clear_manual_rasters: () => void
  handle_file_upload: (arg0_file: File, arg1_target: 'single' | 'diff_a' | 'diff_b') => Promise<void>
  is_manual_raster_active: boolean
}

/**
 * Hook to manage custom GeoPNG raster file upload with isolated Single Image vs Image Difference
 * upload slots, clean redecoding on encoding changes, and consistent legend/raster synchronisation.
 *
 * @param {UseAppFileUploadOptions} arg0_options
 *
 * @returns {UseAppFileUploadResult}
 */
export function useAppFileUpload (arg0_options: UseAppFileUploadOptions): UseAppFileUploadResult {
  //Convert from parameters
  let active_file_name = arg0_options.active_file_name
  let active_layer_id = arg0_options.active_layer_id
  let app_mode = arg0_options.app_mode
  let data_format = arg0_options.data_format
  let diff_name_a = arg0_options.diff_name_a
  let diff_name_b = arg0_options.diff_name_b
  let is_manual_raster_active_prop = arg0_options.is_manual_raster_active
  let set_active_file_name = arg0_options.set_active_file_name
  let set_active_layer_id = arg0_options.set_active_layer_id
  let set_bounds_mode = arg0_options.set_bounds_mode
  let set_diff_name_a = arg0_options.set_diff_name_a
  let set_diff_name_b = arg0_options.set_diff_name_b
  let set_is_manual_raster_active_prop = arg0_options.set_is_manual_raster_active
  let set_legend_subtitle = arg0_options.set_legend_subtitle
  let set_legend_title = arg0_options.set_legend_title
  let set_max_val_override = arg0_options.set_max_val_override
  let set_min_val_override = arg0_options.set_min_val_override
  let set_raster_a = arg0_options.set_raster_a
  let set_raster_b = arg0_options.set_raster_b
  let set_raster_version = arg0_options.set_raster_version
  let set_raw_bytes_a = arg0_options.set_raw_bytes_a
  let set_raw_bytes_b = arg0_options.set_raw_bytes_b
  let t = arg0_options.t

  //Declare local instance variables
  let diff_bytes_a_ref = useRef<Uint8Array | null>(null)
  let diff_bytes_b_ref = useRef<Uint8Array | null>(null)
  let diff_raster_a_ref = useRef<DecodedRaster | null>(null)
  let diff_raster_b_ref = useRef<DecodedRaster | null>(null)
  let [internal_manual_raster_active, set_internal_manual_raster_active] = useState<boolean>(false)
  let is_manual_raster_active = is_manual_raster_active_prop !== undefined ? is_manual_raster_active_prop : internal_manual_raster_active
  let set_is_manual_raster_active = set_is_manual_raster_active_prop || set_internal_manual_raster_active
  let is_manual_raster_active_ref = useRef<boolean>(is_manual_raster_active)
  let last_decoded_format_ref = useRef<DataFormat>(data_format)
  let prev_app_mode_ref = useRef<AppMode>(app_mode)
  let single_bytes_ref = useRef<Uint8Array | null>(null)
  let single_raster_ref = useRef<DecodedRaster | null>(null)

  //Function body
  useEffect(() => {
    is_manual_raster_active_ref.current = is_manual_raster_active
  }, [is_manual_raster_active])

  let apply_manual_legend = useCallback(
    (
      arg0_mode: AppMode,
      arg1_single_name: string,
      arg2_diff_a: string,
      arg3_diff_b: string
    ) => {
      if (arg0_mode === 'Single Image') {
        if (arg1_single_name) {
          set_legend_title(arg1_single_name.replace(/\.[^/.]+$/, ''))
          set_legend_subtitle(t.sidebar.upload.uploadedGeoPng || 'Uploaded GeoPNG')
        } else {
          set_legend_title('Value')
          set_legend_subtitle('')
        }
      } else if (arg0_mode === 'Image Difference') {
        if (arg2_diff_a && arg3_diff_b) {
          let clean_a = arg2_diff_a.replace(/\.[^/.]+$/, '')
          let clean_b = arg3_diff_b.replace(/\.[^/.]+$/, '')
          set_legend_title(`${clean_a} vs ${clean_b}`)
          set_legend_subtitle(t.sidebar.upload.differenceTitle || 'Difference')
        } else if (arg2_diff_a) {
          set_legend_title(arg2_diff_a.replace(/\.[^/.]+$/, ''))
          set_legend_subtitle(t.sidebar.upload.differenceA || 'Difference (A)')
        } else if (arg3_diff_b) {
          set_legend_title(arg3_diff_b.replace(/\.[^/.]+$/, ''))
          set_legend_subtitle(t.sidebar.upload.differenceB || 'Difference (B)')
        } else {
          set_legend_title('Value')
          set_legend_subtitle('')
        }
      }
    },
    [set_legend_subtitle, set_legend_title, t]
  )

  let clear_manual_rasters = useCallback(() => {
    single_bytes_ref.current = null
    single_raster_ref.current = null
    diff_bytes_a_ref.current = null
    diff_bytes_b_ref.current = null
    diff_raster_a_ref.current = null
    diff_raster_b_ref.current = null
    is_manual_raster_active_ref.current = false
    set_is_manual_raster_active(false)
    set_active_file_name('')
    set_diff_name_a('')
    set_diff_name_b('')
    set_raw_bytes_a(null)
    set_raw_bytes_b(null)
  }, [
    set_active_file_name,
    set_diff_name_a,
    set_diff_name_b,
    set_is_manual_raster_active,
    set_raw_bytes_a,
    set_raw_bytes_b,
  ])

  //Re-decode only when user changes manual upload encoding format; never clobber active server layers
  useEffect(() => {
    if (data_format === last_decoded_format_ref.current)
      return
    last_decoded_format_ref.current = data_format

    let has_any_bytes = Boolean(single_bytes_ref.current || diff_bytes_a_ref.current || diff_bytes_b_ref.current)
    if (!has_any_bytes)
      return

    let cancelled = false
    let redecode = async function () {
      try {
        if (single_bytes_ref.current) {
          let decoded_single = await decodeRawGeoPngBufferAsync(single_bytes_ref.current, data_format)
          if (!cancelled)
            single_raster_ref.current = decoded_single
        }
        if (diff_bytes_a_ref.current) {
          let decoded_a = await decodeRawGeoPngBufferAsync(diff_bytes_a_ref.current, data_format)
          if (!cancelled)
            diff_raster_a_ref.current = decoded_a
        }
        if (diff_bytes_b_ref.current) {
          let decoded_b = await decodeRawGeoPngBufferAsync(diff_bytes_b_ref.current, data_format)
          if (!cancelled)
            diff_raster_b_ref.current = decoded_b
        }

        if (!cancelled && is_manual_raster_active_ref.current) {
          if (app_mode === 'Single Image') {
            set_raster_a(single_raster_ref.current)
            set_raster_b(null)
          } else {
            set_raster_a(diff_raster_a_ref.current)
            set_raster_b(diff_raster_b_ref.current)
          }
          set_raster_version((arg0_v: number) => arg0_v + 1)
        }
      } catch (arg0_err) {
        console.error('Failed to re-decode uploaded GeoPNG file:', arg0_err)
      }
    }
    redecode()

    return () => {
      cancelled = true
    }
  }, [app_mode, data_format, set_raster_a, set_raster_b, set_raster_version])

  //Keep active displayed raster and legend consistent when switching between Single Image and Image Difference
  useEffect(() => {
    let mode_changed = prev_app_mode_ref.current !== app_mode
    prev_app_mode_ref.current = app_mode

    if (!is_manual_raster_active)
      return

    apply_manual_legend(app_mode, active_file_name, diff_name_a, diff_name_b)

    if (mode_changed && (!active_layer_id || active_layer_id === 'default_basemap')) {
      if (app_mode === 'Single Image') {
        set_raw_bytes_a(single_bytes_ref.current)
        set_raw_bytes_b(null)
        set_raster_a(single_raster_ref.current)
        set_raster_b(null)
      } else {
        set_raw_bytes_a(diff_bytes_a_ref.current)
        set_raw_bytes_b(diff_bytes_b_ref.current)
        set_raster_a(diff_raster_a_ref.current)
        set_raster_b(diff_raster_b_ref.current)
      }
      set_raster_version((arg0_v: number) => arg0_v + 1)
    }
  }, [
    active_file_name,
    active_layer_id,
    app_mode,
    apply_manual_legend,
    diff_name_a,
    diff_name_b,
    is_manual_raster_active,
    set_raster_a,
    set_raster_b,
    set_raster_version,
    set_raw_bytes_a,
    set_raw_bytes_b,
  ])

  let handle_file_upload = useCallback(
    async function (arg0_file: File, arg1_target: 'single' | 'diff_a' | 'diff_b') {
      let file = arg0_file
      let target = arg1_target

      let buffer: ArrayBuffer
      let decoded: DecodedRaster
      let next_diff_a = diff_name_a
      let next_diff_b = diff_name_b
      let next_single = active_file_name
      let uint8: Uint8Array

      try {
        buffer = await file.arrayBuffer()
        uint8 = new Uint8Array(buffer)
        decoded = await decodeRawGeoPngBufferAsync(uint8, data_format)
        last_decoded_format_ref.current = data_format

        if (target === 'single') {
          next_single = file.name
          single_bytes_ref.current = uint8
          single_raster_ref.current = decoded
          set_active_file_name(file.name)
          set_raw_bytes_a(uint8)
          set_raw_bytes_b(null)
          set_raster_a(decoded)
          set_raster_b(null)
          apply_manual_legend('Single Image', next_single, next_diff_a, next_diff_b)
        } else if (target === 'diff_a') {
          next_diff_a = file.name
          diff_bytes_a_ref.current = uint8
          diff_raster_a_ref.current = decoded
          set_diff_name_a(file.name)
          set_raw_bytes_a(uint8)
          set_raw_bytes_b(diff_bytes_b_ref.current)
          set_raster_a(decoded)
          set_raster_b(diff_raster_b_ref.current)
          apply_manual_legend('Image Difference', next_single, next_diff_a, next_diff_b)
        } else if (target === 'diff_b') {
          next_diff_b = file.name
          diff_bytes_b_ref.current = uint8
          diff_raster_b_ref.current = decoded
          set_diff_name_b(file.name)
          set_raw_bytes_a(diff_bytes_a_ref.current)
          set_raw_bytes_b(uint8)
          set_raster_a(diff_raster_a_ref.current)
          set_raster_b(decoded)
          apply_manual_legend('Image Difference', next_single, next_diff_a, next_diff_b)
        }

        is_manual_raster_active_ref.current = true
        set_is_manual_raster_active(true)
        set_active_layer_id('default_basemap')
        set_bounds_mode('Manual')
        set_min_val_override('')
        set_max_val_override('')
        set_raster_version((arg0_v: number) => arg0_v + 1)
      } catch (arg0_err) {
        console.error('Failed to load GeoPNG file:', arg0_err)
      }
    },
    [
      active_file_name,
      apply_manual_legend,
      data_format,
      diff_name_a,
      diff_name_b,
      set_active_file_name,
      set_active_layer_id,
      set_bounds_mode,
      set_diff_name_a,
      set_diff_name_b,
      set_is_manual_raster_active,
      set_max_val_override,
      set_min_val_override,
      set_raster_a,
      set_raster_b,
      set_raster_version,
      set_raw_bytes_a,
      set_raw_bytes_b,
    ]
  )

  //Return statement
  return {
    clear_manual_rasters,
    handle_file_upload,
    is_manual_raster_active,
  }
}
