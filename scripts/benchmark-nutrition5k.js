import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createMealEstimator } from '../src/meal-estimate.js';
const root = 'artifacts/nutrition5k-benchmark';
const models = ['google/gemini-3.1-flash-lite', 'anthropic/claude-haiku-5.5', 'openai/gpt-6-luna'];
const manifest = JSON.parse(await readFile(`${root}/manifest.json`));
await mkdir(`${root}/responses`, { recursive: true });
const results = JSON.parse(
  await readFile(`${root}/results.json`).catch(() => '{"results":[]}'),
).results;
let currentRaw = null;
let spent = results.reduce((s, r) => s + (r.cost ?? 0.01), 0);
const key = process.env.OPENROUTER_API_KEY;
async function keyInfo() {
  const r = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw Error(`Key check HTTP ${r.status}`);
  const { data } = await r.json();
  return {
    usage_monthly: data.usage_monthly,
    usage: data.usage,
    limit: data.limit,
    limit_reset: data.limit_reset,
    limit_remaining: data.limit_remaining,
  };
}
const before = await keyInfo();
if (before.limit_remaining < 0.1) throw Error('Need $0.10 remaining for trial headroom');
const estimator = createMealEstimator({
  requireMonthlyCap: false,
  fetcher: async (...args) => {
    const r = await fetch(...args);
    if (String(args[0]).endsWith('/chat/completions'))
      currentRaw = {
        status: r.status,
        body: await r
          .clone()
          .json()
          .catch(() => null),
      };
    return r;
  },
});
const protocol = {
  models,
  max_tokens: 1200,
  reasoning: false,
  temperature: 0,
  automatic_retries: 0,
  run_budget_usd: 0.1,
  truth_in_prompt: false,
  prompt_source: 'src/meal-estimate.js',
  estimator_sha256: createHash('sha256')
    .update(await readFile('src/meal-estimate.js'))
    .digest('hex'),
  run_start: new Date().toISOString(),
  key_before: before,
};
await writeFile(`${root}/protocol.json`, JSON.stringify(protocol, null, 2));
for (const sample of manifest.samples) {
  for (const model of models) {
    if (results.some((r) => r.id === sample.id && r.model === model)) continue;
    if (spent + 0.01 > 0.1) throw Error('Run budget exhausted; checkpoint saved');
    currentRaw = null;
    const start = Date.now();
    let row = { id: sample.id, model };
    try {
      const prediction = await estimator(await readFile(sample.image), 'image/jpeg', model);
      const totals = Object.fromEntries(
        ['kcal', 'weight_g', 'protein_g', 'fat_g', 'carbs_g'].map((k) => [
          k,
          prediction.foods.reduce((s, f) => s + f[k], 0),
        ]),
      );
      row = { ...row, status: 'ok', prediction, totals };
    } catch (error) {
      row = { ...row, status: 'error', error: error.message };
    }
    row.milliseconds = Date.now() - start;
    row.cost = currentRaw?.body?.usage?.cost ?? null;
    row.prompt_tokens = currentRaw?.body?.usage?.prompt_tokens ?? null;
    row.completion_tokens = currentRaw?.body?.usage?.completion_tokens ?? null;
    row.finish_reason = currentRaw?.body?.choices?.[0]?.finish_reason ?? null;
    row.provider = currentRaw?.body?.provider ?? null;
    row.response_file = `responses/${sample.id}-${model.replaceAll('/', '_')}.json`;
    await writeFile(`${root}/${row.response_file}`, JSON.stringify(currentRaw, null, 2));
    spent += row.cost ?? 0.01;
    results.push(row);
    await writeFile(
      `${root}/results.json`,
      JSON.stringify({ spent_or_reserved_usd: spent, results }, null, 2),
    );
    console.log(
      JSON.stringify({
        n: results.length,
        id: row.id,
        model,
        status: row.status,
        kcal: row.totals?.kcal,
        truth: sample.truth.kcal,
        cost: row.cost,
        error: row.error,
        ms: row.milliseconds,
      }),
    );
  }
}
protocol.key_after = await keyInfo();
protocol.run_end = new Date().toISOString();
protocol.key_usage_delta = protocol.key_after.usage - protocol.key_before.usage;
await writeFile(`${root}/protocol.json`, JSON.stringify(protocol, null, 2));
console.log('Complete; charged or reserved:', spent);
