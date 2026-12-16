// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import SessionSidePanelColumn from '../SessionSidePanelColumn.jsx';

afterEach(cleanup);

describe('SessionSidePanelColumn', () => {
  it('hides the mobile drawer scrim from assistive tech', () => {
    const { container } = render(
      <SessionSidePanelColumn
        showTasks
        isNewSessionRoute={false}
        isSidePanelOpen={false}
        hideSidePanel={vi.fn()}
      />
    );

    const scrim = container.querySelector('.bg-black\\/50');
    expect(scrim).toBeTruthy();
    expect(scrim.getAttribute('aria-hidden')).toBe('true');
  });
});
