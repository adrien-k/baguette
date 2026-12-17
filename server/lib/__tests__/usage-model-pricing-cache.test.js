import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';
import {
  clearUsageModelPricingCache,
  pricingSourceForModel,
  resolveModelPricingRates,
} from '../usage-model-pricing.js';

const db = createTestDb({ beforeEach, afterEach });

describe('usage_model_pricing override cache', () => {
  beforeEach(() => {
    clearUsageModelPricingCache();
  });

  it('serves cached overrides until clearUsageModelPricingCache', async () => {
    await db('usage_model_pricing').insert({
      model_id: 'custom-model',
      price_input: 3,
      price_output: 4,
      price_cache_write: null,
      price_cache_read: null,
    });

    const first = await resolveModelPricingRates(db, 'custom-model', {});
    expect(first?.input).toBe(3);

    await db('usage_model_pricing').where({ model_id: 'custom-model' }).update({ price_input: 99 });

    const stillCached = await resolveModelPricingRates(db, 'custom-model', {});
    expect(stillCached?.input).toBe(3);

    clearUsageModelPricingCache();
    const refreshed = await resolveModelPricingRates(db, 'custom-model', {});
    expect(refreshed?.input).toBe(99);
  });

  it('resolves provider-prefixed models against bare custom overrides and built-in rules', async () => {
    await db('usage_model_pricing').insert({
      model_id: 'muse-ember-1.1',
      price_input: 0.4,
      price_output: 1.6,
      price_cache_write: null,
      price_cache_read: 0.04,
    });

    const rates = await resolveModelPricingRates(db, 'opencode-go/muse-ember-1.1', {});
    expect(rates).toEqual({
      input: 0.4,
      cacheWrite: null,
      cacheRead: 0.04,
      output: 1.6,
    });

    const customSource = await pricingSourceForModel(db, 'opencode-go/muse-ember-1.1');
    expect(customSource.source).toBe('custom');

    const builtinSource = await pricingSourceForModel(db, 'opencode-go/glm-5.3-flash');
    expect(builtinSource.source).toBe('builtin');

    const missingSource = await pricingSourceForModel(db, 'opencode-go/truly-unpriced-model');
    expect(missingSource.source).toBe('missing');
  });
});
