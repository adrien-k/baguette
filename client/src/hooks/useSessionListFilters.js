import { useState } from 'react';
import { usePersistentState } from './usePersistentState.js';

const STORAGE_KEY = 'session-list-filters';

/**
 * Sidebar session list UI filters: name search (in-memory) and hide toggles (persisted per device).
 */
export function useSessionListFilters() {
  const { useState: makeField } = usePersistentState(STORAGE_KEY);
  const [hideLoops, setHideLoops] = makeField('hideLoops', false);
  const [hideArchived, setHideArchived] = makeField('hideArchived', false);
  const [hideBots, setHideBots] = makeField('hideBots', false);
  const [searchText, setSearchText] = useState('');
  return {
    searchText,
    setSearchText,
    hideLoops,
    setHideLoops,
    hideArchived,
    setHideArchived,
    hideBots,
    setHideBots,
  };
}
