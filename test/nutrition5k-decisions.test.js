import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decisionRequest,
  decodeDecisions,
  scales,
  decisionModels,
} from '../scripts/nutrition5k-decisions.js';
function answer() {
  return {
    answers: Object.fromEntries(
      Object.keys(scales).map((k) => [
        k,
        { type: 'choice', choice: 'v2', probabilities: { v2: 0.75, v3: 0.25 }, confidence: 0.5 },
      ]),
    ),
  };
}
test('all 4 decision models share fixed rubrics and identical image bytes', () => {
  for (const { id } of decisionModels) {
    const r = decisionRequest(id, Buffer.from('test'));
    assert.equal(Object.keys(r.questions).length, 5);
    assert.equal(Object.keys(r.questions.kcal.criteria).length, 61);
    assert.equal(Object.keys(r.questions.weight_g.criteria).length, 41);
    assert.equal(Object.keys(r.questions.fat_g.criteria).length, 31);
    assert.match(r.state[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.ok(!JSON.stringify(r).includes('truth'));
  }
});
test('choice probabilities convert to expectation into correct physical units; keeps argmax separate', () => {
  const result = decodeDecisions(answer());
  assert.equal(result.totals.kcal, 56.25);
  assert.equal(result.totals.weight_g, 56.25);
  assert.equal(result.totals.protein_g, 11.25);
  assert.equal(result.argmax.kcal, 50);
});
test('rejects bad response probabilities and out-of-grid choices', () => {
  const a = answer();
  a.answers.kcal.choice = 'v800';
  assert.throws(() => decodeDecisions(a), /grid/);
  const b = answer();
  b.answers.weight_g.probabilities = { v2: 0.2 };
  assert.throws(() => decodeDecisions(b), /mass/);
});
