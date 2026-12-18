import type { BorderPropertyFieldLabel, BorderPropertyFields } from '@framework/geopng/types.ts'

export interface BorderPropertyItem {
  bracket_value?: string
  key: string
  label: string
  value: string
}

let reserved_config_keys = ['bracket_property', 'show_in_brackets']

/**
 * Helpers for resolving configured keyframe [2] properties into displayable infobox rows.
 */
export let BorderPropertyUtils = {
  /**
   * Formats a raw property value as a single-line display string.
   *
   * @param {any} arg0_value
   *
   * @returns {string}
   */
  formatValue: function (arg0_value: any): string {
    //Convert from parameters
    let value = arg0_value

    //Return statement
    if (Array.isArray(value)) {
      return value.map((arg0_v) => String(arg0_v)).join(', ')
    } else if (typeof value === 'object') {
      return JSON.stringify(value)
    } else {
      return String(value).replace(/\s*\n+\s*/g, ' ').trim()
    }
  },


  /**
   * Returns a short hostname label for a URL, falling back to the raw value if it cannot be parsed.
   *
   * @param {string} arg0_url
   *
   * @returns {string}
   */
  getLinkLabel: function (arg0_url: string): string {
    //Convert from parameters
    let url = arg0_url

    //Function body
    try {
      //Return statement
      return new URL(url).hostname.replace(/^www\./, '')
    } catch {
      //Return statement
      return url
    }
  },


  /**
   * Returns whether a raw property value carries displayable information.
   *
   * @param {any} arg0_value
   *
   * @returns {boolean}
   */
  isDisplayableValue: function (arg0_value: any): boolean {
    //Convert from parameters
    let value = arg0_value

    //Guard clauses
    if (value === undefined || value === null)
      return false

    //Declare local instance variables
    let normalised = String(value).trim().toLowerCase()

    //Return statement
    return !['', '-1', '0', 'none', 'null', 'undefined'].includes(normalised)
  },


  /**
   * Resolves an optional secondary value to display in round brackets next to the primary field value when enabled by the field config.
   *
   * @param {BorderPropertyFieldLabel | undefined} arg0_field
   * @param {string} arg1_key
   * @param {Record<string, any>} arg2_attributes
   * @param {Record<string, any>} arg3_properties
   * @param {string} arg4_primary_value
   *
   * @returns {string | undefined}
   */
  resolveBracketValue: function (
    arg0_field: BorderPropertyFieldLabel | undefined,
    arg1_key: string,
    arg2_attributes: Record<string, any>,
    arg3_properties: Record<string, any>,
    arg4_primary_value: string
  ): string | undefined {
    //Convert from parameters
    let field = arg0_field
    let key = arg1_key
    let attributes = arg2_attributes
    let properties = arg3_properties
    let primary_value = arg4_primary_value

    //Guard clauses
    if (!field || typeof field !== 'object' || field.show_in_brackets !== true)
      return undefined

    //Declare local instance variables
    let bracket_key = ''
    let formatted_value: string | undefined
    let raw_value: any

    //Function body
    if (typeof field.bracket_property === 'string' && field.bracket_property) {
      bracket_key = field.bracket_property
    } else if (key === 'state_id') {
      bracket_key = 'parent_state_name'
    }

    if (bracket_key) {
      let local_attr_val = attributes[bracket_key]
      if (BorderPropertyUtils.isDisplayableValue(local_attr_val)) {
        raw_value = local_attr_val
      } else {
        raw_value = properties[bracket_key]
      }
      if (BorderPropertyUtils.isDisplayableValue(raw_value)) {
        let local_formatted = BorderPropertyUtils.formatValue(raw_value)
        if (local_formatted !== primary_value)
          formatted_value = local_formatted
      }
    }

    //Return statement
    return formatted_value
  },


  /**
   * Builds ordered infobox rows from configured fields. Values are read from keyframe [2] attributes first, then from computed feature properties.
   *
   * @param {BorderPropertyFields | undefined} arg0_fields
   * @param {Record<string, any> | undefined} arg1_properties
   * @param {string} arg2_locale
   *
   * @returns {BorderPropertyItem[]}
   */
  resolveItems: function (arg0_fields: BorderPropertyFields | undefined, arg1_properties: Record<string, any> | undefined, arg2_locale: string): BorderPropertyItem[] {
    //Convert from parameters
    let fields = arg0_fields
    let properties = arg1_properties
    let locale = arg2_locale

    //Guard clauses
    if (!fields || typeof fields !== 'object' || !properties)
      return []

    //Declare local instance variables
    let all_keys = Object.keys(fields)
    let attributes = properties.attributes || {}
    let items_array: BorderPropertyItem[] = []

    //Function body
    for (let i = 0; i < all_keys.length; i++) {
      let local_key = all_keys[i]
      let local_value = attributes[local_key] ?? properties[local_key]

      if (!BorderPropertyUtils.isDisplayableValue(local_value))
        continue

      let local_field = fields[local_key]
      let local_formatted = BorderPropertyUtils.formatValue(local_value)
      let local_bracket_value = BorderPropertyUtils.resolveBracketValue(local_field, local_key, attributes, properties, local_formatted)

      items_array.push({
        bracket_value: local_bracket_value,
        key: local_key,
        label: BorderPropertyUtils.resolveLabel(local_field, local_key, locale),
        value: local_formatted,
      })
    }

    //Return statement
    return items_array
  },


  /**
   * Resolves a configured field label for the active locale.
   *
   * @param {BorderPropertyFieldLabel | undefined} arg0_label
   * @param {string} arg1_key - Fallback when no label resolves.
   * @param {string} arg2_locale
   *
   * @returns {string}
   */
  resolveLabel: function (arg0_label: BorderPropertyFieldLabel | undefined, arg1_key: string, arg2_locale: string): string {
    //Convert from parameters
    let label = arg0_label
    let key = arg1_key
    let locale = arg2_locale

    //Guard clauses
    if (typeof label === 'string')
      return label || key
    if (!label || typeof label !== 'object')
      return key

    //Declare local instance variables
    let all_entries = Object.entries(label)
    let fallback_label = ''
    let locale_label: boolean | string | undefined

    //Function body
    if (!reserved_config_keys.includes(locale))
      locale_label = label[locale]

    if (typeof locale_label === 'string' && locale_label) {
      fallback_label = locale_label
    } else if (typeof label['en-GB'] === 'string' && label['en-GB']) {
      fallback_label = label['en-GB']
    } else {
      for (let i = 0; i < all_entries.length; i++) {
        let [local_entry_key, local_entry_val] = all_entries[i]
        if (!reserved_config_keys.includes(local_entry_key) && typeof local_entry_val === 'string' && local_entry_val) {
          fallback_label = local_entry_val
          break
        }
      }
    }

    //Return statement
    return fallback_label || key
  },
}
