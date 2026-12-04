import { useMemo } from 'react';
import ComposerParamPicker from './ComposerParamPicker.jsx';

/**
 * Session sidebar list filters (hide loops / archived) via the shared composer settings menu.
 */
export default function SessionListFiltersMenu({ filters, placement = 'bottom-start' }) {
  const items = useMemo(() => {
    if (!filters) return [];
    return [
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

  return (
    <ComposerParamPicker items={items} placement={placement} ariaLabel="Session list filters" />
  );
}
