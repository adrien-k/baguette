// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mockFind = vi.hoisted(() => vi.fn());

vi.mock('../../feathers.js', () => ({
  usageModelPricingService: {
    find: mockFind,
  },
}));

vi.mock('../../hooks/useSdkMetas.js', () => ({
  useSdkMetas: () => ({
    getMeta: (key) =>
      key === 'cursor'
        ? { key: 'cursor', label: 'Cursor', usesAgentPricingTable: true }
        : { key, label: key, usesAgentPricingTable: false },
  }),
}));

vi.mock('../../hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => true,
}));

vi.mock('../AgentConfigLogo.jsx', () => ({ default: () => null }));

import SessionModelSelect from '../SessionModelSelect.jsx';

function renderSelect(props = {}) {
  const queryClient = createTestQueryClient();
  const Wrapper = makeQueryClientWrapper(queryClient);
  return render(
    <Wrapper>
      <SessionModelSelect
        agentConfigKey="cursor"
        model="custom-unknown-model"
        params={null}
        models={[{ id: 'custom-unknown-model', display_name: 'Custom Unknown' }]}
        onModelChange={vi.fn()}
        {...props}
      />
    </Wrapper>
  );
}

beforeEach(() => {
  mockFind.mockReset();
});

afterEach(cleanup);

describe('SessionModelSelect pricing warning', () => {
  it('shows warning when model has no built-in or custom pricing', async () => {
    mockFind.mockResolvedValue({
      data: [
        {
          model_id: 'custom-unknown-model',
          source: 'missing',
          price_input: null,
          price_output: null,
        },
      ],
      total: 1,
    });

    renderSelect();
    await waitFor(() => {
      expect(
        screen.getByText('No pricing data for this model — session cost will not be estimated.')
      ).toBeTruthy();
    });
  });

  it('hides warning when model has custom pricing in usage_model_pricing', async () => {
    mockFind.mockResolvedValue({
      data: [
        {
          model_id: 'custom-unknown-model',
          source: 'custom',
          price_input: 1.5,
          price_cache_write: null,
          price_cache_read: 0.25,
          price_output: 6,
        },
      ],
      total: 1,
    });

    renderSelect();

    await waitFor(() => {
      expect(
        screen.queryByText('No pricing data for this model — session cost will not be estimated.')
      ).toBeNull();
    });
  });

  it('hides warning for built-in pricing table models without needing custom rows', async () => {
    mockFind.mockResolvedValue({ data: [], total: 0 });

    renderSelect({
      model: 'claude-sonnet-5-5',
      models: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }],
    });

    await waitFor(() => {
      expect(mockFind).toHaveBeenCalled();
    });
    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });

  it('hides warning for provider-prefixed model when bare id has custom pricing', async () => {
    mockFind.mockResolvedValue({
      data: [
        {
          model_id: 'muse-ember-1.1',
          source: 'custom',
          price_input: 0.4,
          price_cache_write: null,
          price_cache_read: 0.04,
          price_output: 1.6,
        },
      ],
      total: 1,
    });

    renderSelect({
      model: 'opencode-go/muse-ember-1.1',
      models: [{ id: 'opencode-go/muse-ember-1.1', display_name: 'Muse Ember 1.1' }],
    });

    await waitFor(() => {
      expect(mockFind).toHaveBeenCalled();
    });
    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });

  it('hides warning when server reports source builtin even if absent from static table', async () => {
    mockFind.mockResolvedValue({
      data: [
        {
          model_id: 'server-only-builtin-model',
          source: 'builtin',
          price_input: 1,
          price_cache_write: null,
          price_cache_read: null,
          price_output: 2,
        },
      ],
      total: 1,
    });

    renderSelect({
      model: 'server-only-builtin-model',
      models: [{ id: 'server-only-builtin-model', display_name: 'Server Builtin' }],
    });

    await waitFor(() => {
      expect(mockFind).toHaveBeenCalled();
    });
    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });

  it('hides warning for provider-prefixed built-in models', async () => {
    mockFind.mockResolvedValue({ data: [], total: 0 });

    renderSelect({
      model: 'opencode-go/glm-5.3-flash',
      models: [{ id: 'opencode-go/glm-5.3-flash', display_name: 'GLM 5.3 Flash' }],
    });

    await waitFor(() => {
      expect(mockFind).toHaveBeenCalled();
    });
    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });

  it('shows warning for genuinely unpriced provider-prefixed model', async () => {
    mockFind.mockResolvedValue({
      data: [
        {
          model_id: 'truly-unpriced-model',
          source: 'missing',
          price_input: null,
          price_output: null,
        },
      ],
      total: 1,
    });

    renderSelect({
      model: 'opencode-go/truly-unpriced-model',
      models: [{ id: 'opencode-go/truly-unpriced-model', display_name: 'Unpriced' }],
    });

    await waitFor(() => {
      expect(
        screen.getByText('No pricing data for this model — session cost will not be estimated.')
      ).toBeTruthy();
    });
  });

  it('does not show warning while pricing catalog is still pending', () => {
    mockFind.mockImplementation(() => new Promise(() => {}));

    renderSelect({
      model: 'opencode-go/muse-ember-1.1',
      models: [{ id: 'opencode-go/muse-ember-1.1', display_name: 'Muse Ember 1.1' }],
    });

    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });

  it('does not show warning when pricing catalog load fails', async () => {
    mockFind.mockRejectedValue(new Error('network error'));

    renderSelect({
      model: 'opencode-go/muse-ember-1.1',
      models: [{ id: 'opencode-go/muse-ember-1.1', display_name: 'Muse Ember 1.1' }],
    });

    await waitFor(() => {
      expect(mockFind).toHaveBeenCalled();
    });
    expect(
      screen.queryByText('No pricing data for this model — session cost will not be estimated.')
    ).toBeNull();
  });
});
