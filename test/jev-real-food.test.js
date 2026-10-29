import test from 'node:test';
import assert from 'node:assert/strict';
import { foodCandidates, itemRequest, decodeItems } from '../scripts/jev-real-food.js';
function answers(p = 0) {
  return {
    answers: Object.fromEntries(foodCandidates.map(([id]) => [id, { type: 'noul', noul: p }])),
  };
}
test('one shared fixed food vocabulary, with no free-text generation request', () => {
  const p = itemRequest(Buffer.from('image'));
  assert.equal(foodCandidates.length, 40);
  assert.equal(new Set(foodCandidates.map((x) => x[0])).size, 40);
  assert.equal(Object.keys(p.questions).length, 40);
  assert.ok(Object.values(p.questions).every((q) => q.type === 'noul'));
  assert.match(p.state[1].image_url.url, /^data:image\/jpeg;base64,/);
});
test('multi-label probabilities preserve uncertainty and do not invent item names', () => {
  const a = answers();
  a.answers.rice.noul = 0.9;
  a.answers.sushi.noul = 0.7;
  a.answers.tuna.noul = 0.5;
  const r = decodeItems(a);
  assert.deepEqual(
    r.filter((x) => x.status === 'selected').map((x) => x.id),
    ['rice', 'sushi'],
  );
  assert.equal(r.find((x) => x.id === 'tuna').status, 'ambiguous');
  assert.ok(r.every((x) => foodCandidates.some((f) => f[0] === x.id && f[1] === x.name)));
});
test('missing and invalid item probabilities are rejected', () => {
  const a = answers();
  delete a.answers.rice;
  assert.throws(() => decodeItems(a), /rice/);
  const b = answers();
  b.answers.rice.noul = 1.2;
  assert.throws(() => decodeItems(b), /rice/);
});
