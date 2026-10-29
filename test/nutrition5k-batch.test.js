import test from 'node:test';
import assert from 'node:assert/strict';
import { batchPlan } from '../scripts/nutrition5k-batch.js';
const manifest = { samples: Array.from({ length: 10 }, (_, i) => ({ id: `dish_${i}` })) };
test('batch respects Sonnet mandatory reasoning and matches Terra OFF/LOW photos', () => {
  const [sonnet, terra] = batchPlan(
    manifest,
    'https://files.example.test/nutrition5k',
    'test prompt',
  );
  assert.equal(sonnet.requests.length, 10);
  assert.ok(
    sonnet.requests.every((r) => r.custom_id.endsWith('__low') && r.body.reasoning.enabled),
  );
  assert.equal(terra.requests.length, 20);
  for (const plan of [sonnet, terra]) {
    assert.equal(new Set(plan.requests.map((r) => r.custom_id)).size, plan.requests.length);
    assert.ok(Object.keys(plan).indexOf('requests') > Object.keys(plan).indexOf('provider'));
    assert.equal(plan.provider.allow_fallbacks, false);
    assert.ok(plan.requests.every((r) => r.body.max_tokens === 3072));
  }
  for (let i = 0; i < 10; i++) {
    const [off, on] = terra.requests.slice(i * 2, i * 2 + 2);
    assert.deepEqual(off.body.messages, on.body.messages);
    assert.deepEqual(sonnet.requests[i].body.messages, on.body.messages);
    assert.equal(off.body.reasoning.enabled, false);
    assert.deepEqual(on.body.reasoning, { enabled: true, effort: 'low' });
    assert.match(off.body.messages[1].content[1].image_url.url, /^https:\/\//);
    assert.ok(!JSON.stringify(off).includes('base64'));
  }
});
test('rejects non HTTPS URLs and changed sample count', () => {
  for (const url of [
    'http://example.test/',
    'https://u:p@example.test/',
    'https://example.test/?secret=x',
  ])
    assert.throws(() => batchPlan(manifest, url, 'prompt'));
  assert.throws(() => batchPlan({ samples: [] }, 'https://example.test/', 'prompt'));
});
