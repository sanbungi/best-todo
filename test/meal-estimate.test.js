import test from 'node:test';
import assert from 'node:assert/strict';
import { createMealEstimator, models } from '../src/meal-estimate.js';
const food = { name: 'ご飯', weight_g: 150, kcal: 234, protein_g: 3, fat_g: 0.5, carbs_g: 55 };
function mock(limit = 0.9, reset = 'monthly', foods = [food]) {
  const calls = [];
  return {
    calls,
    fetcher: async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        json: async () =>
          url.endsWith('/key')
            ? { data: { limit, limit_reset: reset, limit_remaining: 0.8 } }
            : {
                choices: [
                  { message: { content: JSON.stringify({ foods, assumptions: '量は概算' }) } },
                ],
                usage: { cost: 0.001 },
              },
      };
    },
  };
}
test('requires configured key and capped monthly budget before paid call', async () => {
  await assert.rejects(
    createMealEstimator({ key: '' })(Buffer.from('x'), 'image/jpeg'),
    /OPENROUTER/,
  );
  for (const [limit, reset] of [
    [null, 'monthly'],
    [1, 'monthly'],
    [0.9, 'daily'],
  ]) {
    const m = mock(limit, reset);
    await assert.rejects(
      createMealEstimator({ key: 'test', fetcher: m.fetcher })(Buffer.from('x'), 'image/jpeg'),
      /月額上限/,
    );
    assert.equal(m.calls.length, 1);
  }
});
test('all selected models use bounded single image request and return actual cost', async () => {
  for (const model of models) {
    const m = mock();
    const result = await createMealEstimator({ key: 'test', fetcher: m.fetcher })(
      Buffer.from('x'),
      'image/jpeg',
      model,
    );
    assert.equal(result.cost, 0.001);
    const request = JSON.parse(m.calls[1].opts.body);
    assert.equal(request.model, model);
    assert.equal(request.max_tokens, 1200);
    assert.equal(request.provider.allow_fallbacks, false);
    assert.match(request.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  }
});
test('rejects negative predictions and non food images', async () => {
  for (const foods of [[], [{ ...food, kcal: -2 }]]) {
    const m = mock(0.9, 'monthly', foods);
    await assert.rejects(
      createMealEstimator({ key: 'test', fetcher: m.fetcher })(Buffer.from('x'), 'image/jpeg'),
    );
  }
});

test('accepts JSON wrapped in Markdown fences from vision providers', async () => {
  const m = mock();
  const fetcher = async (...args) => {
    const r = await m.fetcher(...args);
    const data = await r.json();
    if (data.choices)
      data.choices[0].message.content = '```json\n' + data.choices[0].message.content + '\n```';
    return { ok: true, json: async () => data };
  };
  const result = await createMealEstimator({ key: 'test', fetcher })(
    Buffer.from('x'),
    'image/jpeg',
    'anthropic/claude-haiku-5.5',
  );
  assert.equal(result.foods[0].kcal, 234);
});
