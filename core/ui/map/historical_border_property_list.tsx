import React from 'react'
import type { BorderPropertyFields } from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import { BorderPropertyUtils, type BorderPropertyItem } from './historical_border_property_utils'

export interface HistoricalBorderPropertyListProps {
  asFragment?: boolean
  beforeKeySlot?: { content: React.ReactNode; targetKey: string }
  fields?: BorderPropertyFields
  properties?: Record<string, any>
  showDivider?: boolean
}

/**
 * Standardised key/value viewer for de jure and de facto country infoboxes. Field keys and labels are configured in common/layers/atlas.json5.
 *
 * @param {HistoricalBorderPropertyListProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let HistoricalBorderPropertyList: React.FC<HistoricalBorderPropertyListProps> = function (arg0_props) {
  //Convert from parameters
  let as_fragment = Boolean(arg0_props.asFragment)
  let before_key_slot = arg0_props.beforeKeySlot
  let fields = arg0_props.fields
  let properties = arg0_props.properties
  let show_divider = Boolean(arg0_props.showDivider)

  //Declare local instance variables
  let content: React.ReactElement
  let has_target_key = false
  let items_array: BorderPropertyItem[]
  let localisation = useLocalisation()

  //Function body
  items_array = BorderPropertyUtils.resolveItems(fields, properties, localisation.locale)

  //Guard clauses
  if (items_array.length === 0 && !before_key_slot)
    return null

  has_target_key = Boolean(
    before_key_slot &&
    items_array.some((arg0_item) => arg0_item.key === before_key_slot.targetKey)
  )

  content = (
    <React.Fragment>
      {show_divider && (
        <hr className="col-span-2 border-0 border-t border-border/50 my-2 w-full" />
      )}
      {items_array.map((arg0_item) => {
        let is_link = /^https?:\/\//i.test(arg0_item.value)
        let title_str = arg0_item.value
        if (arg0_item.bracket_value)
          title_str = `${arg0_item.value} (${arg0_item.bracket_value})`

        return (
          <React.Fragment key={arg0_item.key}>
            {before_key_slot && arg0_item.key === before_key_slot.targetKey && before_key_slot.content}
            <span className="text-muted-foreground">{arg0_item.label}</span>
            {is_link ? (
              <a
                href={arg0_item.value}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[rgb(200,40,40)] font-medium hover:underline min-w-0"
                title={arg0_item.value}
              >
                <span className="truncate">{BorderPropertyUtils.getLinkLabel(arg0_item.value)}</span>
                <Icon name="open_in_new" size={10} className="shrink-0 text-[rgb(200,40,40)]" />
              </a>
            ) : (
              <span className="text-foreground font-medium truncate" title={title_str}>
                {arg0_item.value}
                {arg0_item.bracket_value && (
                  <span className="font-normal text-muted-foreground ml-1">({arg0_item.bracket_value})</span>
                )}
              </span>
            )}
          </React.Fragment>
        )
      })}
      {before_key_slot && !has_target_key && before_key_slot.content}
    </React.Fragment>
  )

  if (as_fragment) {
    //Return statement
    return content
  }

  //Return statement
  return (
    <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5 p-2 bg-muted/20 border border-border/50 text-[11px]">
      {content}
    </div>
  )
}
