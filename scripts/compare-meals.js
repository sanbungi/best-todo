import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createMealEstimator, models } from '../src/meal-estimate.js';
const input = process.argv[2];
if (!input)
  throw Error(
    'Usage: node --env-file=.env scripts/compare-meals.js photo.jpg-or-directory [--trial]',
  );
const selected =
  process.argv
    .find((a) => a.startsWith('--models='))
    ?.slice(9)
    .split(',') || models;
if (selected.some((m) => !models.includes(m))) throw Error('Unsupported model');
const output =
  process.argv.find((a) => a.startsWith('--output='))?.slice(9) ||
  'artifacts/meal-estimate/comparison.json';
const trial = process.argv.includes('--trial');
const files = (await stat(input)).isDirectory()
  ? (await readdir(input))
      .filter((f) => /\.jpe?g$/i.test(f))
      .sort()
      .slice(0, 15)
      .map((f) => path.join(input, f))
  : [input];
const estimate = createMealEstimator({
  requireMonthlyCap: !trial,
  fetcher: async (...args) => {
    const response = await fetch(...args);
    if (String(args[0]).endsWith('/chat/completions')) {
      const raw = await response
        .clone()
        .json()
        .catch(() => null);
      await writeFile(output + '.last-response.json', JSON.stringify(raw, null, 2));
    }
    return response;
  },
});
const results = [];
let spent = 0;
for (const file of files) {
  const image = await readFile(file);
  if (image.length > 1500000) throw Error('Use JPEGs of at most 1.5 MB');
  for (const model of selected) {
    // Leave $0.01 for the next bounded request; unknown/error charges reserve that amount.
    if (spent + 0.01 > 0.1) throw Error('Trial budget reached; results already saved');
    const start = Date.now();
    try {
      const result = await estimate(image, 'image/jpeg', model);
      spent += typeof result.cost === 'number' ? result.cost : 0.01;
      results.push({
        photo: path.basename(file),
        ...result,
        total_kcal: result.foods.reduce((s, f) => s + f.kcal, 0),
        milliseconds: Date.now() - start,
      });
    } catch (error) {
      spent += 0.01;
      results.push({
        photo: path.basename(file),
        model,
        error: error.message,
        milliseconds: Date.now() - start,
      });
    }
    await writeFile(output, JSON.stringify({ spent_or_reserved_usd: spent, results }, null, 2));
    const last = results.at(-1);
    console.log(
      JSON.stringify({
        photo: last.photo,
        model,
        kcal: last.total_kcal,
        cost: last.cost,
        error: last.error,
        ms: last.milliseconds,
        spent_or_reserved_usd: spent,
      }),
    );
  }
}
