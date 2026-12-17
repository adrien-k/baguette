// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSessionListFilters } from '../useSessionListFilters.js';

describe('useSessionListFilters', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists hide toggles across remounts', () => {
    const first = renderHook(() => useSessionListFilters());
    expect(first.result.current.hideBots).toBe(false);
    act(() => {
      first.result.current.setHideLoops(true);
      first.result.current.setHideArchived(true);
      first.result.current.setHideBots(true);
    });
    first.unmount();

    const second = renderHook(() => useSessionListFilters());
    expect(second.result.current.hideLoops).toBe(true);
    expect(second.result.current.hideArchived).toBe(true);
    expect(second.result.current.hideBots).toBe(true);
  });

  it('does not persist search text', () => {
    const first = renderHook(() => useSessionListFilters());
    act(() => {
      first.result.current.setSearchText('my session');
    });
    first.unmount();

    const second = renderHook(() => useSessionListFilters());
    expect(second.result.current.searchText).toBe('');
  });
});
