import { describe, expect, it } from 'vitest';
import { feathers } from 'feathers';
import { registerSdkServices } from '../index.js';

describe('registerSdkServices', () => {
  it('mounts codex-login from the codex plugin', () => {
    const app = feathers();
    app.set('db', () => {});
    registerSdkServices(app);
    const service = app.service('codex-login');
    expect(service).toBeTruthy();
    expect(typeof service.start).toBe('function');
    expect(typeof service.status).toBe('function');
    expect(typeof service.cancel).toBe('function');
  });
});
