// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom';
import {
  USAGE_FILTERS_STORAGE_KEY,
  useUsagePageState,
  usageFiltersFromSearchParams,
} from '../useUsagePageState.js';

afterEach(cleanup);

function wrapperFor(initial = '/usage') {
  return function Wrapper({ children }) {
    return (
      <MemoryRouter initialEntries={[initial]}>
        <Routes>
          <Route path="/usage" element={children} />
        </Routes>
      </MemoryRouter>
    );
  };
}

describe('usageFiltersFromSearchParams', () => {
  it('defaults days to 30 when absent', () => {
    const params = new URLSearchParams();
    expect(usageFiltersFromSearchParams(params).days).toBe(30);
  });
});

describe('useUsagePageState', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('hydrates URL from localStorage when visiting /usage with no query', async () => {
    localStorage.setItem(
      USAGE_FILTERS_STORAGE_KEY,
      JSON.stringify({
        days: '7',
        repo: 'acme/widgets',
        model: 'claude-opus',
      })
    );

    const { result } = renderHook(() => useUsagePageState(), {
      wrapper: wrapperFor('/usage'),
    });

    await waitFor(() => {
      expect(result.current.days).toBe(7);
      expect(result.current.repo).toBe('acme/widgets');
      expect(result.current.model).toBe('claude-opus');
    });
  });

  it('persists filter changes to localStorage', async () => {
    const { result } = renderHook(() => useUsagePageState(), {
      wrapper: wrapperFor('/usage'),
    });

    await waitFor(() => expect(result.current.days).toBe(30));

    act(() => {
      result.current.setFilter({ days: '90', agent_type: 'builder' });
    });

    expect(JSON.parse(localStorage.getItem(USAGE_FILTERS_STORAGE_KEY))).toMatchObject({
      days: '90',
      agent_type: 'builder',
    });
    expect(result.current.days).toBe(90);
    expect(result.current.agentType).toBe('builder');
  });

  it('restores breakdown dimension after remount', async () => {
    const first = renderHook(() => useUsagePageState(), {
      wrapper: wrapperFor('/usage?days=30'),
    });
    await waitFor(() => expect(first.result.current.days).toBe(30));

    act(() => {
      first.result.current.setDimension('model');
    });
    first.unmount();

    const second = renderHook(() => useUsagePageState(), {
      wrapper: wrapperFor('/usage?days=30'),
    });
    await waitFor(() => expect(second.result.current.dimension).toBe('model'));
  });

  it('writes URL query values into localStorage on first load', async () => {
    const { result } = renderHook(() => useUsagePageState(), {
      wrapper: wrapperFor('/usage?days=7&repo=acme%2Falpha&user_id=42'),
    });

    await waitFor(() => expect(result.current.userId).toBe('42'));

    expect(JSON.parse(localStorage.getItem(USAGE_FILTERS_STORAGE_KEY))).toMatchObject({
      days: '7',
      repo: 'acme/alpha',
      user_id: '42',
    });
  });

  it('does not hydrate filters when tab=pricing (legacy redirect)', async () => {
    localStorage.setItem(USAGE_FILTERS_STORAGE_KEY, JSON.stringify({ days: '7' }));

    const { result } = renderHook(
      () => {
        const state = useUsagePageState();
        const [params] = useSearchParams();
        return { days: state.days, search: params.toString() };
      },
      { wrapper: wrapperFor('/usage?tab=pricing') }
    );

    await new Promise((r) => setTimeout(r, 30));
    expect(result.current.search).toBe('tab=pricing');
    expect(JSON.parse(localStorage.getItem(USAGE_FILTERS_STORAGE_KEY))).toMatchObject({
      days: '7',
    });
  });
});
