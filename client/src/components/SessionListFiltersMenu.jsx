import { useMemo } from 'react';
import { ListFilter } from 'lucide-react';
import ComposerParamPicker from './ComposerParamPicker.jsx';

/**
 * Session sidebar list filters (hide bots / loops / archived) via the shared composer settings menu.
 */
export default function SessionListFiltersMenu({
  filters,
  placement = 'bottom-end',
  tooltipPlacement = 'bottom',
  triggerClassName = 'flex h-8 w-8 md:h-7 md:w-7 items-center justify-center rounded-md',
}) {
  const items = useMemo(() => {
    if (!filters) return [];
    return [
      {
        id: 'hide-bots',
        kind: 'toggle',
        label: 'Hide bots',
        currentValue: filters.hideBots ? 'on' : 'off',
        valueLabel: filters.hideBots ? 'on' : 'off',
        options: [
          { value: 'on', label: 'on' },
          { value: 'off', label: 'off' },
        ],
        onSelect: (value) => filters.setHideBots?.(value === 'on'),
      },
      {
        id: 'hide-loops',
        kind: 'toggle',
        label: 'Hide loops',
        currentValue: filters.hideLoops ? 'on' : 'off',
        valueLabel: filters.hideLoops ? 'on' : 'off',
        options: [
          { value: 'on', label: 'on' },
          { value: 'off', label: 'off' },
        ],
        onSelect: (value) => filters.setHideLoops(value === 'on'),
      },
      {
        id: 'hide-archived',
        kind: 'toggle',
        label: 'Hide archived',
        currentValue: filters.hideArchived ? 'on' : 'off',
        valueLabel: filters.hideArchived ? 'on' : 'off',
        options: [
          { value: 'on', label: 'on' },
          { value: 'off', label: 'off' },
        ],
        onSelect: (value) => filters.setHideArchived(value === 'on'),
      },
    ];
  }, [filters]);

  if (!items.length) return null;

  const hasActiveFilter = Boolean(filters.hideBots || filters.hideLoops || filters.hideArchived);

  return (
    <ComposerParamPicker
      items={items}
      placement={placement}
      tooltipPlacement={tooltipPlacement}
      ariaLabel="Session list filters"
      triggerIcon={ListFilter}
      triggerActive={hasActiveFilter}
      triggerClassName={triggerClassName}
    />
  );
}
