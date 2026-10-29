import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createMealEstimator } from '../src/meal-estimate.js';
const base = 'artifacts/nutrition5k-benchmark',
  out = `${base}/luna-thinking-low`,
  model = 'openai/gpt-6-luna';
await mkdir(`${out}/responses`, { recursive: true });
const manifest = JSON.parse(await readFile(`${base}/manifest.json`));
const prior = JSON.parse(await readFile(`${base}/scored-results.json`)).results.filter(
  (r) => r.model === model,
);
let rows = JSON.parse(await readFile(`${out}/results.json`).catch(() => '{"results":[]}')).results;
const key = process.env.OPENROUTER_API_KEY;
if (!key) throw Error('Missing API key');
async function keyInfo() {
  const r = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw Error(`Key HTTP ${r.status}`);
  const { data: d } = await r.json();
  return {
    usage_monthly: d.usage_monthly,
    limit: d.limit,
    limit_reset: d.limit_reset,
    limit_remaining: d.limit_remaining,
  };
}
const before = await keyInfo();
if (
  !Number.isFinite(before.usage_monthly) ||
  before.usage_monthly + 0.03 > 0.9 ||
  before.limit_remaining < 0.03
)
  throw Error('Insufficient monthly trial headroom');
let raw = null;
const estimator = createMealEstimator({
  requireMonthlyCap: false,
  fetcher: async (url, opts) => {
    if (String(url).endsWith('/chat/completions')) {
      const body = JSON.parse(opts.body);
      body.reasoning = { enabled: true, effort: 'low' };
      opts = { ...opts, body: JSON.stringify(body) };
      const r = await fetch(url, opts);
      raw = {
        status: r.status,
        body: await r
          .clone()
          .json()
          .catch(() => null),
      };
      return r;
    }
    return fetch(url, opts);
  },
});
const protocol = {
  model,
  reasoning: { enabled: true, effort: 'low' },
  max_tokens: 1200,
  temperature: 0,
  automatic_retries: 0,
  run_budget_usd: 0.03,
  truth_in_prompt: false,
  baseline: '../scored-results.json',
  comparison:
    'Historical OFF vs new LOW; same images, prompt, token cap, temperature and estimator; provider/time may differ',
  estimator_sha256: createHash('sha256')
    .update(await readFile('src/meal-estimate.js'))
    .digest('hex'),
  key_before: before,
  start: new Date().toISOString(),
};
await writeFile(`${out}/protocol.json`, JSON.stringify(protocol, null, 2));
for (const s of manifest.samples) {
  if (rows.some((r) => r.id === s.id)) continue;
  const spent = rows.reduce((a, r) => a + (r.cost ?? 0.002), 0);
  if (spent + 0.002 > 0.03) throw Error('Run budget reached');
  const image = await readFile(s.image);
  const oldRaw = JSON.parse(
    await readFile(`${base}/${prior.find((r) => r.id === s.id).response_file}`),
  );
  raw = null;
  const start = Date.now();
  let row = { id: s.id, model, input_sha256: createHash('sha256').update(image).digest('hex') };
  try {
    const prediction = await estimator(image, 'image/jpeg', model);
    row = {
      ...row,
      status: 'ok',
      prediction,
      totals: Object.fromEntries(
        ['kcal', 'weight_g', 'protein_g', 'fat_g', 'carbs_g'].map((k) => [
          k,
          prediction.foods.reduce((a, f) => a + f[k], 0),
        ]),
      ),
    };
  } catch (e) {
    row = { ...row, status: 'error', error: e.message };
  }
  row = {
    ...row,
    milliseconds: Date.now() - start,
    cost: raw?.body?.usage?.cost ?? null,
    usage: raw?.body?.usage,
    finish_reason: raw?.body?.choices?.[0]?.finish_reason,
    provider: raw?.body?.provider,
    baseline_provider: oldRaw.body?.provider,
    response_file: `responses/${s.id}.json`,
  };
  await writeFile(`${out}/${row.response_file}`, JSON.stringify(raw, null, 2));
  rows.push(row);
  await writeFile(`${out}/results.json`, JSON.stringify({ results: rows }, null, 2));
  console.log(
    JSON.stringify({
      id: row.id,
      status: row.status,
      cost: row.cost,
      reasoning_tokens: row.usage?.completion_tokens_details?.reasoning_tokens,
      error: row.error,
    }),
  );
}
protocol.key_after = await keyInfo();
protocol.end = new Date().toISOString();
await writeFile(`${out}/protocol.json`, JSON.stringify(protocol, null, 2));
