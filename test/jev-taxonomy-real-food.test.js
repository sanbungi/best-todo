import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  taxonomyVocabulary,
  taxonomyRequest,
  decodeTaxonomy,
} from '../scripts/jev-taxonomy-real-food.js';
// The taxonomy is a local dataset that is not in the repository (see scripts/build-food-taxonomy.py).
const taxonomy = await readFile(
  new URL('../data/food-taxonomy/jev-packaged-food-candidates.json', import.meta.url),
  'utf8',
).then(JSON.parse, (error) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
const skip = taxonomy ? false : 'data/food-taxonomy is not available';
const vocab = taxonomy && taxonomyVocabulary(taxonomy);
test('uses 53 valid source IDs and one labelled local cup-noodle compound', { skip }, () => {
  assert.equal(vocab.length, 54);
  assert.equal(vocab.filter((c) => c.source_id?.startsWith('en:')).length, 53);
  const cup = vocab.find((c) => c.id === 'app_cup_noodles');
  assert.equal(cup.source_id, null);
  assert.match(cup.origin, /application/);
  const payload = taxonomyRequest(Buffer.from('image'), vocab);
  assert.equal(Object.keys(payload.questions).length, 54);
  assert.ok(Object.values(payload.questions).every((q) => q.type === 'noul'));
  assert.match(payload.state[1].image_url.url, /^data:image\/jpeg;base64,/);
});
test('retains taxonomy provenance and uncertainty in parsed item results', { skip }, () => {
  const body = {
    answers: Object.fromEntries(vocab.map((c) => [c.id, { type: 'noul', noul: 0.2 }])),
  };
  body.answers.off_instant_noodles.noul = 0.8;
  body.answers.app_cup_noodles.noul = 0.5;
  const result = decodeTaxonomy(body, vocab);
  assert.equal(result[0].source_id, 'en:instant-noodles');
  assert.equal(result[0].status, 'selected');
  assert.equal(result.find((c) => c.id === 'app_cup_noodles').status, 'ambiguous');
  delete body.answers.off_waters;
  assert.throws(() => decodeTaxonomy(body, vocab), /off_waters/);
});
