// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => {
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  const listeners = [];
  const diff = vi.fn(() => {
    const d = deferred();
    diff.queue.push(d);
    return d.promise;
  });
  diff.queue = [];

  return {
    sessions: {
      diff,
      on: (event, listener) => listeners.push({ event, listener }),
      off: (event, listener) => {
        const index = listeners.findIndex((l) => l.event === event && l.listener === listener);
        if (index !== -1) listeners.splice(index, 1);
      },
    },
    messages: { on: vi.fn(), off: vi.fn() },
  };
});

vi.mock('../../feathers.js', () => ({
  sessionsService: mocks.sessions,
  messagesService: mocks.messages,
}));

import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';
import { useSessionDiff } from '../useSessionDiff.js';

const SESSION = { id: 5 };

function renderDiff({
  session = SESSION,
  selectedCommit = 'all',
  enabled = true,
  selectedFile = null,
} = {}) {
  return renderHook(
    ({ sessionArg, selectedCommitArg, enabledArg, selectedFileArg }) =>
      useSessionDiff(sessionArg, selectedCommitArg, enabledArg, selectedFileArg),
    {
      initialProps: {
        sessionArg: session,
        selectedCommitArg: selectedCommit,
        enabledArg: enabled,
        selectedFileArg: selectedFile,
      },
      wrapper: makeQueryClientWrapper(createTestQueryClient()),
    }
  );
}

beforeEach(() => {
  mocks.sessions.diff.mockClear();
  mocks.sessions.diff.queue.length = 0;
});

afterEach(cleanup);

describe('useSessionDiff', () => {
  it('does not send file_by_file when switching from a large all-commits diff to one commit', async () => {
    const { result, rerender } = renderDiff();
    await waitFor(() => expect(mocks.sessions.diff).toHaveBeenCalledTimes(1));
    expect(mocks.sessions.diff).toHaveBeenLastCalledWith({ id: 5 });

    await act(async () => {
      mocks.sessions.diff.queue[0].resolve({
        diff: 'file one',
        file_by_file: true,
        file_path: 'a.js',
      });
    });
    await waitFor(() => expect(result.current.fileByFile).toBe(true));
    await act(async () => {});

    rerender({
      sessionArg: SESSION,
      selectedCommitArg: 'abc1234',
      enabledArg: true,
      selectedFileArg: 'a.js',
    });
    await waitFor(() => {
      const commitCalls = mocks.sessions.diff.mock.calls.filter(
        (args) => args[0] && args[0].commit === 'abc1234'
      );
      expect(commitCalls.length).toBeGreaterThan(0);
    });

    const commitCalls = mocks.sessions.diff.mock.calls.filter(
      (args) => args[0] && args[0].commit === 'abc1234'
    );
    expect(commitCalls.every((args) => args[0].file_by_file !== true)).toBe(true);
    expect(result.current.fileByFile).toBe(false);

    const lastCommitCall = commitCalls[commitCalls.length - 1][0];
    await act(async () => {
      mocks.sessions.diff.queue[mocks.sessions.diff.mock.calls.length - 1].resolve({
        diff: 'small commit',
        file_by_file: false,
        file_path: null,
      });
    });
    await waitFor(() => expect(result.current.diff).toBe('small commit'));
    expect(result.current.fileByFile).toBe(false);
    expect(lastCommitCall.commit).toBe('abc1234');
  });

  it('keeps file_by_file when changing files within the same oversized commit', async () => {
    const { result, rerender } = renderDiff({ selectedCommit: 'abc1234' });
    await waitFor(() =>
      expect(mocks.sessions.diff).toHaveBeenLastCalledWith({ id: 5, commit: 'abc1234' })
    );

    await act(async () => {
      mocks.sessions.diff.queue[0].resolve({
        diff: 'file one',
        file_by_file: true,
        file_path: 'a.js',
      });
    });
    await waitFor(() => expect(result.current.fileByFile).toBe(true));
    await act(async () => {});

    rerender({
      sessionArg: SESSION,
      selectedCommitArg: 'abc1234',
      enabledArg: true,
      selectedFileArg: 'b.js',
    });
    await waitFor(() =>
      expect(mocks.sessions.diff).toHaveBeenLastCalledWith({
        id: 5,
        commit: 'abc1234',
        file_path: 'b.js',
        file_by_file: true,
      })
    );

    expect(mocks.sessions.diff).toHaveBeenLastCalledWith({
      id: 5,
      commit: 'abc1234',
      file_path: 'b.js',
      file_by_file: true,
    });
  });

  it('does not reuse file_by_file from a previous oversized commit', async () => {
    const { rerender } = renderDiff({ selectedCommit: 'aaa1111' });
    await waitFor(() => expect(mocks.sessions.diff).toHaveBeenCalled());
    await act(async () => {
      mocks.sessions.diff.queue[0].resolve({
        diff: 'big a',
        file_by_file: true,
        file_path: 'a.js',
      });
    });
    await waitFor(() => expect(mocks.sessions.diff).toHaveBeenCalledTimes(1));
    await act(async () => {});

    rerender({
      sessionArg: SESSION,
      selectedCommitArg: 'bbb2222',
      enabledArg: true,
      selectedFileArg: 'a.js',
    });
    await waitFor(() => {
      const bCalls = mocks.sessions.diff.mock.calls.filter(
        (args) => args[0] && args[0].commit === 'bbb2222'
      );
      expect(bCalls.length).toBeGreaterThan(0);
    });

    const bCalls = mocks.sessions.diff.mock.calls.filter(
      (args) => args[0] && args[0].commit === 'bbb2222'
    );
    expect(bCalls.length).toBeGreaterThan(0);
    expect(bCalls.every((args) => args[0].file_by_file !== true)).toBe(true);
  });
});
