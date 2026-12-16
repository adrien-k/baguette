import { useCallback, useRef, useState } from 'react';
import AnchoredMenu from '../AnchoredMenu.jsx';
import { useSearchableSelectAsync } from './useSearchableSelectAsync.js';
import { DROPDOWN_PANEL_CLASS } from '../../utils/ui.js';

const COLOR_CLASSES = {
  amber: { ring: 'focus:ring-brand/50' },
  violet: { ring: 'focus:ring-merged/50' },
};

/** Match `INPUT_CLASS` / native selects (`border-strong`), not a persistent brand outline. */
const CLOSED_CONTROL_CLASS =
  'w-full rounded-md border border-strong bg-control px-3 py-2.5 text-sm text-fg';

/**
 * Searchable select with a text input for filtering and a dropdown list.
 *
 * Props:
 *   value            – currently selected value (from getOptionValue)
 *   onChange(value)  – called with getOptionValue(option) on select, or '' on clear
 *   options          – static options (ignored when getOptions is set)
 *   getOptions       – optional async (query: string) => options; enables server-side
 *                      search with debouncing; query is the current input (may be '').
 *                      Should return an array; invalid rows (bad shape, duplicate keys,
 *                      getOptionValue/getOptionLabel errors) are dropped.
 *   getOptionsDebounceMs – debounce for getOptions when query is non-empty (default 300)
 *   asyncRefetchKey  – when getOptions is set, changing this value refetches the open panel (e.g. org id)
 *   loading          – external loading (e.g. parent fetching); combined with internal fetch state
 *   disabled         – disable input entirely
 *   color            – 'amber' | 'violet' (default 'amber')
 *   placeholder      – input placeholder when idle
 *   loadingText      – placeholder while loading
 *   emptyText        – placeholder when options is empty (and not loading)
 *   disabledText     – when disabled with no closed selection, input placeholder; when disabled
 *                      with a selection shown, native `title` tooltip on that row
 *   getOptionValue   – (option) => string key — default: identity (for string arrays)
 *   getOptionLabel   – (option) => string for filtering — default: String(option)
 *   renderOption     – (option) => ReactNode for dropdown row — default: getOptionLabel
 *   renderSelected   – (option) => ReactNode for selected display — default: getOptionLabel
 *   isOptionDisabled – optional (option) => boolean; disabled rows are shown but not selectable
 */
export default function SearchableSelect({
  value,
  onChange,
  options = [],
  getOptions,
  getOptionsDebounceMs = 300,
  asyncRefetchKey,
  loading = false,
  disabled = false,
  color = 'amber',
  placeholder = 'Search...',
  loadingText = 'Loading…',
  emptyText = 'No options',
  disabledText,
  getOptionValue = (o) => o,
  getOptionLabel = (o) => String(o),
  renderOption,
  renderSelected,
  isOptionDisabled,
  id,
}) {
  const [search, setSearch] = useState(null); // null means search is closed
  const inputRef = useRef(null);
  const isOpen = search !== null;
  const { ring } = COLOR_CLASSES[color] ?? COLOR_CLASSES.amber;

  const { fetchedOptions, asyncLoading, fetchForQuery, debouncedFetch, cancelDebouncedFetch } =
    useSearchableSelectAsync({
      getOptions,
      getOptionValue,
      getOptionLabel,
      getOptionsDebounceMs,
      asyncRefetchKey,
      search,
    });

  const primeAsyncEmptyQuery = useCallback(() => {
    if (!getOptions) return;
    cancelDebouncedFetch();
    void fetchForQuery('');
  }, [getOptions, cancelDebouncedFetch, fetchForQuery]);

  const listSource = getOptions ? fetchedOptions : options;
  /** Parent-driven loading only — never tie this to async fetches: disabling the input steals focus. */
  const inputDisabled = disabled || loading;
  const showLoadingPlaceholder = loading || (getOptions && asyncLoading);

  const filteredOptions = getOptions
    ? listSource
    : listSource.filter(
        (o) => !search || getOptionLabel(o).toLowerCase().includes(search.toLowerCase())
      );

  const selectedItem = value ? listSource.find((o) => getOptionValue(o) === value) : null;

  const closeSearch = useCallback(() => {
    setSearch(null);
    cancelDebouncedFetch();
  }, [cancelDebouncedFetch]);

  const showClosedSelected = search === null && (selectedItem || value);

  const showEmptyAsPlaceholder =
    listSource.length === 0 && search !== null && !showLoadingPlaceholder;

  let inputPlaceholder = placeholder;
  if (showClosedSelected) inputPlaceholder = '';
  else if (disabled && disabledText) inputPlaceholder = disabledText;
  else if (showLoadingPlaceholder) inputPlaceholder = loadingText;
  else if (showEmptyAsPlaceholder) inputPlaceholder = emptyText;

  const renderSelectedContent = () => {
    if (selectedItem) {
      return renderSelected ? renderSelected(selectedItem) : getOptionLabel(selectedItem);
    }
    return String(value);
  };

  const inputId = showClosedSelected ? undefined : id;
  const closedControlId = showClosedSelected ? id : undefined;
  let closedButtonLabel;
  if (!id) closedButtonLabel = 'Change selection';

  const openSearchAndFocus = () => {
    setSearch('');
    primeAsyncEmptyQuery();
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleInputChange = (next) => {
    setSearch(next);
    if (!getOptions) return;
    if (next === '') {
      primeAsyncEmptyQuery();
    } else {
      debouncedFetch(next);
    }
  };

  return (
    <AnchoredMenu
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeSearch();
      }}
      placement="bottom-start"
      matchReferenceWidth
      className={`max-h-48 overflow-y-auto ${DROPDOWN_PANEL_CLASS} divide-y divide-line`}
      reference={({ ref, referenceProps }) => (
        <div ref={ref} {...referenceProps} className="relative">
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            value={search ?? ''}
            onChange={(e) => handleInputChange(e.target.value)}
            onFocus={() => {
              if (search !== null) return;
              setSearch('');
              primeAsyncEmptyQuery();
            }}
            onClick={() => {
              if (search === null) {
                setSearch('');
                primeAsyncEmptyQuery();
              }
            }}
            placeholder={inputPlaceholder}
            disabled={inputDisabled}
            aria-hidden={showClosedSelected ? true : undefined}
            tabIndex={showClosedSelected ? -1 : undefined}
            className={
              showClosedSelected
                ? 'pointer-events-none absolute h-px w-px overflow-hidden opacity-0 border-0 p-0'
                : `w-full rounded-md border border-strong bg-control px-3 py-2.5 text-sm text-fg placeholder-faint focus:border-transparent focus:outline-none focus:ring-2 ${ring} disabled:cursor-not-allowed`
            }
          />
          {showClosedSelected &&
            (disabled ? (
              <button
                type="button"
                id={closedControlId}
                disabled
                title={disabledText ?? undefined}
                className={`${CLOSED_CONTROL_CLASS} cursor-not-allowed text-left`}
              >
                {renderSelectedContent()}
              </button>
            ) : (
              <button
                type="button"
                id={closedControlId}
                onClick={openSearchAndFocus}
                className={`${CLOSED_CONTROL_CLASS} text-left cursor-pointer focus:outline-none focus:ring-2 ${ring}`}
                aria-label={closedButtonLabel}
              >
                {renderSelectedContent()}
              </button>
            ))}
        </div>
      )}
    >
      {!disabled && !loading && filteredOptions.length === 0 && search !== null && !asyncLoading ? (
        <p className="px-3 py-2.5 text-sm text-faint">{emptyText}</p>
      ) : null}
      {!disabled &&
        !loading &&
        filteredOptions.map((o) => {
          const optionDisabled = isOptionDisabled?.(o) ?? false;
          return (
            <button
              key={getOptionValue(o)}
              type="button"
              disabled={optionDisabled}
              onClick={() => {
                onChange(getOptionValue(o));
                closeSearch();
              }}
              className={`w-full text-left px-3 py-2.5 text-sm transition-colors ${
                optionDisabled ? 'text-faint cursor-not-allowed' : 'text-fg hover:bg-control/50'
              }`}
            >
              {renderOption ? renderOption(o) : getOptionLabel(o)}
            </button>
          );
        })}
    </AnchoredMenu>
  );
}
