// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import ErrorBoundary from '../ErrorBoundary.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function QuietBoundary({ children, resetKey, title, compact }) {
  return (
    <ErrorBoundary resetKey={resetKey} title={title} compact={compact}>
      {children}
    </ErrorBoundary>
  );
}

function MaybeBoom({ crash, message = 'exploded' }) {
  if (crash) throw new Error(message);
  return <div>ok content</div>;
}

function ChunkBoom() {
  const error = new Error('Failed to fetch dynamically imported module: /assets/Session.js');
  error.name = 'ChunkLoadError';
  throw error;
}

describe('ErrorBoundary', () => {
  it('renders children when nothing throws', () => {
    render(
      <QuietBoundary>
        <div>hello</div>
      </QuietBoundary>
    );
    expect(screen.getByText('hello')).toBeTruthy();
  });

  it('captures a render error and shows the message plus recovery actions', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <QuietBoundary title="This view hit an unexpected error">
        <MaybeBoom crash message="widget failed" />
      </QuietBoundary>
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'This view hit an unexpected error' })).toBeTruthy();
    expect(screen.getByText('widget failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy();
  });

  it('notes chunk-load failures in the fallback copy', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <QuietBoundary>
        <ChunkBoom />
      </QuietBoundary>
    );
    expect(screen.getByText(/could not load its files/i)).toBeTruthy();
    expect(screen.getByText(/Failed to fetch dynamically imported module/)).toBeTruthy();
  });

  it('renders children again after Try again when the child no longer throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    function Harness() {
      const [crash, setCrash] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setCrash(false)}>
            fix child
          </button>
          <QuietBoundary>
            <MaybeBoom crash={crash} />
          </QuietBoundary>
        </>
      );
    }

    render(<Harness />);
    expect(screen.getByText('exploded')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'fix child' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('ok content')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears the error automatically when resetKey changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { rerender } = render(
      <QuietBoundary resetKey="1:chat">
        <MaybeBoom crash message="keyed failure" />
      </QuietBoundary>
    );
    expect(screen.getByText('keyed failure')).toBeTruthy();

    rerender(
      <QuietBoundary resetKey="1:diff">
        <MaybeBoom crash={false} />
      </QuietBoundary>
    );
    expect(screen.getByText('ok content')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
