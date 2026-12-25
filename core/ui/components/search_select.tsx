import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@ui/components/icon'

export interface SearchSelectOption {
  id: string
  label: string
  searchText?: string
}

export interface SearchSelectProps {
  className?: string
  dataAttr?: string
  disabled?: boolean
  emptyLabel?: string
  iconName?: string
  onChange: (arg0_id: string) => void
  onRemoveOption?: (arg0_id: string) => void
  options: SearchSelectOption[]
  placeholder?: string
  removeOptionLabel?: string
  searchPlaceholder?: string
  value: string
}

/**
 * Reusable searchable dropdown menu (search select) with keyboard dismissal, filtering,
 * and optional per-item removal action matching Dataview's sharp-bordered control design.
 *
 * @param {SearchSelectProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let SearchSelect: React.FC<SearchSelectProps> = function (
  arg0_props: SearchSelectProps
): React.ReactElement {
  //Convert from parameters
  let class_name = arg0_props.className || ''
  let data_attr = arg0_props.dataAttr || 'search-select'
  let disabled = Boolean(arg0_props.disabled)
  let empty_label = arg0_props.emptyLabel || 'No results found.'
  let icon_name = arg0_props.iconName
  let on_change = arg0_props.onChange
  let on_remove_option = arg0_props.onRemoveOption
  let options = arg0_props.options || []
  let placeholder = arg0_props.placeholder || 'Select...'
  let remove_option_label = arg0_props.removeOptionLabel || 'Remove'
  let search_placeholder = arg0_props.searchPlaceholder || 'Search...'
  let value = arg0_props.value

  //Declare local instance variables
  let container_ref = useRef<HTMLDivElement>(null)
  let [is_open, set_is_open] = useState<boolean>(false)
  let [search_query, set_search_query] = useState<string>('')

  let filtered_options = useMemo(() => {
    let q = search_query.toLowerCase().trim()
    if (!q)
      return options
    return options.filter((arg0_opt) => {
      let haystack = `${arg0_opt.label} ${arg0_opt.id} ${arg0_opt.searchText || ''}`.toLowerCase()
      return haystack.includes(q)
    })
  }, [options, search_query])

  let selected_option = useMemo(
    () => options.find((arg0_opt) => arg0_opt.id === value) || null,
    [options, value]
  )

  //Function body
  useEffect(() => {
    let handleClickOutside = function (arg0_e: MouseEvent): void {
      if (container_ref.current && !container_ref.current.contains(arg0_e.target as Node))
        set_is_open(false)
    }
    let handleKeyDown = function (arg0_e: KeyboardEvent): void {
      if (arg0_e.key === 'Escape')
        set_is_open(false)
    }

    if (is_open) {
      document.addEventListener('mousedown', handleClickOutside)
      document.addEventListener('keydown', handleKeyDown)
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [is_open])

  let handleSelect = function (arg0_id: string): void {
    on_change(arg0_id)
    set_is_open(false)
    set_search_query('')
  }

  //Return statement
  return (
    <div
      ref={container_ref}
      data-search-select={data_attr}
      className={`relative ${class_name}`}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={disabled}
          aria-expanded={is_open}
          aria-haspopup="listbox"
          data-search-select-trigger={data_attr}
          onClick={() => {
            set_is_open((arg0_prev) => {
              let next_open = !arg0_prev
              if (!next_open)
                set_search_query('')
              return next_open
            })
          }}
          className="flex-1 min-w-0 h-[var(--ui-control-height)] flex items-center justify-between gap-1.5 px-2.5 text-[var(--body-font-size)] rounded-none border border-input bg-background hover:bg-muted/50 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <div className="flex items-center gap-1.5 flex-1 min-w-0 text-left">
            {icon_name && (
              <Icon name={icon_name} className="text-primary text-xs shrink-0" />
            )}
            <span className={`truncate ${selected_option ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
              {selected_option ? selected_option.label : placeholder}
            </span>
          </div>
          <Icon
            name={is_open ? 'expand_less' : 'expand_more'}
            className="text-muted-foreground text-sm shrink-0"
          />
        </button>

        {selected_option && on_remove_option && (
          <button
            type="button"
            disabled={disabled}
            data-search-select-remove-active={selected_option.id}
            onClick={() => on_remove_option(selected_option.id)}
            title={remove_option_label}
            aria-label={remove_option_label}
            className="h-[var(--ui-control-height)] w-[var(--ui-control-height)] inline-flex items-center justify-center rounded-none border border-input bg-background text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Icon name="close" className="text-xs" />
          </button>
        )}
      </div>

      {is_open && (
        <div
          role="listbox"
          data-search-select-menu={data_attr}
          className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover text-popover-foreground border border-border shadow-md rounded-none overflow-hidden text-[var(--body-font-size)]"
        >
          {/* Search Bar */}
          <div className="p-1.5 border-b border-border">
            <div className="relative">
              <Icon
                name="search"
                className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none"
              />
              <input
                type="text"
                data-search-select-input={data_attr}
                placeholder={search_placeholder}
                value={search_query}
                onChange={(arg0_e) => set_search_query(arg0_e.target.value)}
                onKeyDown={(arg0_e) => {
                  if (arg0_e.key === 'Enter' && filtered_options.length > 0) {
                    arg0_e.preventDefault()
                    handleSelect(filtered_options[0].id)
                  }
                }}
                className="w-full h-[var(--ui-control-height-sm)] pl-7 pr-6 text-[var(--body-font-size)] rounded-none border border-input bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                autoFocus
              />
              {search_query && (
                <button
                  type="button"
                  onClick={() => set_search_query('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                  aria-label="Clear search"
                >
                  <Icon name="close" className="text-xs" />
                </button>
              )}
            </div>
          </div>

          {/* Filtered Option List */}
          <div className="max-h-56 overflow-y-auto p-1 space-y-0.5 custom-scrollbar">
            {filtered_options.map((arg0_opt) => {
              let is_active = arg0_opt.id === value
              return (
                <div
                  key={arg0_opt.id}
                  role="option"
                  aria-selected={is_active}
                  data-search-select-option={arg0_opt.id}
                  className={`flex items-center justify-between gap-1 rounded-none transition-colors ${
                    is_active
                      ? 'bg-primary/20 text-primary'
                      : 'hover:bg-muted text-foreground'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelect(arg0_opt.id)}
                    className="flex-1 min-w-0 min-h-[var(--ui-control-height-sm)] px-2 py-1 flex items-center justify-between gap-1.5 text-left font-medium cursor-pointer"
                  >
                    <span className="truncate">{arg0_opt.label}</span>
                    {is_active && (
                      <Icon name="check" className="text-primary text-xs shrink-0" />
                    )}
                  </button>
                  {on_remove_option && (
                    <button
                      type="button"
                      data-search-select-remove={arg0_opt.id}
                      onClick={(arg0_e) => {
                        arg0_e.stopPropagation()
                        on_remove_option(arg0_opt.id)
                      }}
                      title={remove_option_label}
                      aria-label={`${remove_option_label}: ${arg0_opt.label}`}
                      className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/80 cursor-pointer shrink-0"
                    >
                      <Icon name="close" className="text-xs" />
                    </button>
                  )}
                </div>
              )
            })}
            {filtered_options.length === 0 && (
              <div className="p-2 text-center text-muted-foreground text-[var(--body-font-size)]">
                {empty_label}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
