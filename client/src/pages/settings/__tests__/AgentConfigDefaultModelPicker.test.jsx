// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';

const sdkState = vi.hoisted(() => ({
  meta: { supportsUnboundModelListing: true },
}));

vi.mock('../../../hooks/useSdkMetas.js', () => ({
  useSdkMetas: () => ({
    getMeta: () => sdkState.meta,
    loading: false,
  }),
}));

vi.mock('../../../hooks/useAgentPreferences.js', () => ({
  useCursorModelPrefs: () => ({ cursorModelPrefs: {}, setCursorModelPref: vi.fn() }),
}));

vi.mock('../../../utils/fetchAgentSdkModels.js', () => ({
  fetchAgentConfigModels: vi.fn(async () => ({ models: [], rejected_models: [] })),
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

vi.mock('../../../components/SessionModelSelect.jsx', () => ({
  default: () => <div>model-select</div>,
}));

import AgentConfigDefaultModelPicker from '../AgentConfigDefaultModelPicker.jsx';

afterEach(() => {
  cleanup();
  sdkState.meta = { supportsUnboundModelListing: true };
});

function renderPicker(props) {
  const queryClient = createTestQueryClient();
  const Wrapper = makeQueryClientWrapper(queryClient);
  return render(
    <Wrapper>
      <AgentConfigDefaultModelPicker sdk="claude" {...props} />
    </Wrapper>
  );
}

describe('AgentConfigDefaultModelPicker', () => {
  it('lists models when the SDK meta allows unbound listing', async () => {
    sdkState.meta = { supportsUnboundModelListing: true };
    renderPicker();
    expect(await screen.findByText('model-select')).toBeTruthy();
  });

  it('hides the model list when the SDK meta disallows unbound listing', async () => {
    sdkState.meta = { supportsUnboundModelListing: false };
    renderPicker({ sdk: 'mock' });
    expect(await screen.findByText('This SDK has no model list.')).toBeTruthy();
    expect(screen.queryByText('model-select')).toBeNull();
  });

  it('lists models for a saved config even when unbound listing is off', async () => {
    sdkState.meta = { supportsUnboundModelListing: false };
    renderPicker({ sdk: 'mock', agentConfigId: 4, config: { id: 4, sdk: 'mock' } });
    expect(await screen.findByText('model-select')).toBeTruthy();
  });
});
