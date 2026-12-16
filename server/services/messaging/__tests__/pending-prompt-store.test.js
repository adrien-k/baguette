import { describe, expect, it } from 'vitest';
import { createPendingPromptStore } from '../pending-prompt-store.js';

describe('createPendingPromptStore', () => {
  it('prunes entries older than the TTL and keeps fresh ones', () => {
    const store = createPendingPromptStore({ ttlMs: 1000, maxSize: 10 });
    store.set('old', { createdAt: Date.now() - 5000, resolved: false });
    store.set('fresh', { createdAt: Date.now(), resolved: false });

    store.prune();

    expect(store.get('old')).toBeUndefined();
    expect(store.get('fresh')).toBeDefined();
  });

  it('drops the oldest entries when the store is at max size', () => {
    const store = createPendingPromptStore({ maxSize: 2, ttlMs: 60_000 });
    store.set('a', { createdAt: Date.now(), resolved: false });
    store.set('b', { createdAt: Date.now(), resolved: false });

    const id = store.allocateId('c');
    store.set(id, { createdAt: Date.now(), resolved: false });

    expect(id).toBe('c');
    expect(store.get('a')).toBeUndefined();
    expect(store.get('b')).toBeDefined();
    expect(store.get('c')).toBeDefined();
  });

  it('allocates fallback ids and resets them', () => {
    const store = createPendingPromptStore({ idPrefix: 'p' });
    expect(store.allocateId()).toBe('p1');
    expect(store.allocateId()).toBe('p2');
    expect(store.allocateId(9)).toBe('9');
    store.reset();
    expect(store.allocateId()).toBe('p1');
    expect(store.get('p1')).toBeUndefined();
  });

  it('runs a concurrent resolveOnce mutation only once', async () => {
    const store = createPendingPromptStore();
    store.set('1', { createdAt: Date.now(), resolved: false, resolving: false });

    let calls = 0;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });

    const first = store.resolveOnce('1', async () => {
      calls += 1;
      await gate;
      return 'ok';
    });
    const second = await store.resolveOnce('1', async () => {
      calls += 1;
      return 'no';
    });

    expect(calls).toBe(1);
    expect(second).toMatchObject({ ok: false, reason: 'in_progress' });
    expect(store.get('1').resolving).toBe(true);
    expect(store.get('1').resolved).toBe(false);

    release();
    await expect(first).resolves.toMatchObject({ ok: true, result: 'ok' });
    expect(store.get('1').resolved).toBe(true);
    expect(store.get('1').resolving).toBe(false);
    expect(calls).toBe(1);
  });

  it('clears resolving and leaves resolved false when the mutation throws', async () => {
    const store = createPendingPromptStore();
    store.set('1', { createdAt: Date.now(), resolved: false, resolving: false });

    await expect(
      store.resolveOnce('1', async () => {
        throw new Error('transient');
      })
    ).rejects.toThrow('transient');

    const entry = store.get('1');
    expect(entry.resolving).toBe(false);
    expect(entry.resolved).toBe(false);

    const retried = await store.resolveOnce('1', async () => 'retried');
    expect(retried).toMatchObject({ ok: true, result: 'retried' });
    expect(store.get('1').resolved).toBe(true);
    expect(store.get('1').resolving).toBe(false);
  });
});
