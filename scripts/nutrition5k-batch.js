import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const batchModels = [
  {
    id: 'anthropic/claude-sonnet-5.5',
    provider: 'anthropic',
    label: 'Sonnet 5.5',
    conditions: ['low'],
    prompt: 0.000001,
    completion: 0.000005,
  },
  {
    id: 'openai/gpt-6.1-terra',
    provider: 'openai',
    label: 'GPT-6.1 Terra',
    conditions: ['off', 'low'],
    prompt: 0.0000005,
    completion: 0.0000025,
  },
];
const root = 'artifacts/nutrition5k-benchmark';
const output = `${root}/batch`;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function batchPlan(manifest, baseUrl, prompt) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw Error('Use a public HTTPS folder URL without credentials, query or fragment');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  if (manifest.samples.length !== 10 || new Set(manifest.samples.map((s) => s.id)).size !== 10)
    throw Error('Expected the original 10 unique samples');
  return batchModels.map((model) => ({
    endpoint: '/v1/chat/completions',
    model: model.id,
    provider: { only: [model.provider], allow_fallbacks: false },
    completion_window: '24h',
    requests: manifest.samples.flatMap((sample) =>
      model.conditions.map((condition) => ({
        custom_id: `${sample.id}__${condition}`,
        body: {
          max_tokens: 3072,
          reasoning: condition === 'off' ? { enabled: false } : { enabled: true, effort: 'low' },
          response_format: { type: 'json_object' },
          ...(model.provider === 'openai' ? { prompt_cache_options: { mode: 'explicit' } } : {}),
          messages: [
            { role: 'system', content: prompt },
            {
              role: 'user',
              content: [
                { type: 'text', text: 'この写真の一食分を推定してください。' },
                { type: 'image_url', image_url: { url: new URL(`${sample.id}.jpg`, url).href } },
              ],
            },
          ],
        },
      })),
    ),
  }));
}
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const save = async (file, value) => writeFile(file, JSON.stringify(value, null, 2));
async function api(path, options = {}) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw Error('OPENROUTER_API_KEY is not configured');
  const r = await fetch(`https://openrouter.ai/api/v1/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  const body = await r.json();
  if (!r.ok) throw Error(`OpenRouter HTTP ${r.status}: ${body.error?.message || 'request failed'}`);
  return body;
}
async function verifyImages(plan, manifest) {
  const checks = [];
  for (const sample of manifest.samples) {
    const url = plan[0].requests.find((r) => r.custom_id.startsWith(`${sample.id}__`)).body
      .messages[1].content[1].image_url.url;
    const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw Error(`Image HTTP ${r.status}: ${sample.id}`);
    if (!/^image\/jpeg(?:;|$)/i.test(r.headers.get('content-type') || ''))
      throw Error(`Expected image/jpeg: ${sample.id}`);
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 1500000 || sha(data) !== sample.sha256_input)
      throw Error(`Image bytes differ from the original benchmark: ${sample.id}`);
    checks.push({ id: sample.id, url, sha256: sha(data), bytes: data.length });
  }
  return checks;
}
async function prepare(baseUrl) {
  try {
    await readFile(`${output}/state.json`);
    throw Error('A submitted run already exists; preserve its payloads and use status');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const manifest = await json(`${root}/manifest.json`);
  const snapshot = await readFile(`${root}/source/meal-estimate.snapshot.js`, 'utf8');
  const prompt = snapshot.match(/role: 'system',\s+content:\s+'([^']+)'/)?.[1];
  if (!prompt?.includes('食事写真から食品ごと')) throw Error('Cannot recover the original prompt');
  const plan = batchPlan(manifest, baseUrl, prompt);
  const checks = await verifyImages(plan, manifest);
  await mkdir(output, { recursive: true });
  // Conservative reservation: 10,000 input tokens/request plus the full output cap.
  const reserved = plan.reduce(
    (sum, b, i) =>
      sum + b.requests.length * (10000 * batchModels[i].prompt + 3072 * batchModels[i].completion),
    0,
  );
  if (reserved > 0.85) throw Error('Conservative reservation exceeds $0.85');
  const protocol = {
    created_at: new Date().toISOString(),
    base_url: baseUrl,
    requests: plan.reduce((n, p) => n + p.requests.length, 0),
    max_tokens: 3072,
    conditions_by_model: Object.fromEntries(batchModels.map((m) => [m.id, m.conditions])),
    estimated_input_reservation_per_request: 10000,
    reserved_usd: reserved,
    source_snapshot_sha256: sha(snapshot),
    prompt,
    images: checks,
    notes: [
      'Same prompt and JPEG bytes as original benchmark',
      'New runs omit temperature because both providers do not list it as supported; old runs requested temperature=0',
      'Both new conditions have the same 3072-token output cap; old small-model runs had 1200',
      'Reasoning tokens are billed and share the output cap',
      'Batch queue time is not comparable to synchronous latency',
      'Parameter counts are not established; this compares model tiers, not a controlled model-size experiment',
    ],
  };
  for (const [i, payload] of plan.entries()) await save(`${output}/${i + 1}-payload.json`, payload);
  await save(`${output}/protocol.json`, protocol);
  console.log(
    JSON.stringify({
      prepared: true,
      requests: plan.reduce((n, p) => n + p.requests.length, 0),
      reserved_usd: reserved,
      images_verified: checks.length,
    }),
  );
}
async function submit() {
  const protocol = await json(`${output}/protocol.json`);
  const manifest = await json(`${root}/manifest.json`);
  const plans = await Promise.all([1, 2].map((i) => json(`${output}/${i}-payload.json`)));
  await verifyImages(plans, manifest);
  const { data: key } = await api('key');
  // Check monthly usage independently of a daily-reset key. This is not a provider hard cap.
  if (
    !Number.isFinite(key.usage_monthly) ||
    key.usage_monthly + protocol.reserved_usd > 0.9 ||
    key.limit_remaining < protocol.reserved_usd
  )
    throw Error('Insufficient monthly $0.90 headroom or key remaining balance');
  const catalog = await api('models');
  for (const model of batchModels) {
    const live = catalog.data.find((m) => m.id === model.id + ':batch');
    if (
      !live ||
      Number(live.pricing.prompt) > model.prompt ||
      Number(live.pricing.completion) > model.completion
    )
      throw Error(`Batch price/availability changed: ${model.id}`);
  }
  const state = await json(`${output}/state.json`).catch((e) => {
    if (e.code === 'ENOENT') return { batches: [] };
    throw e;
  });
  for (const [i, payload] of plans.entries()) {
    if (state.batches.some((b) => b.model === payload.model)) continue;
    // Save before POST. Never auto-retry an uncertain submission and create duplicate charges.
    const entry = {
      model: payload.model,
      phase: 'submitting',
      submitted_at: new Date().toISOString(),
      payload_sha256: sha(JSON.stringify(payload)),
    };
    state.batches.push(entry);
    await save(`${output}/state.json`, state);
    try {
      const response = await api('batches', { method: 'POST', body: JSON.stringify(payload) });
      entry.id = response.id;
      entry.phase = response.status;
      await save(`${output}/batch-${i + 1}.json`, response);
      console.log(JSON.stringify({ model: entry.model, id: entry.id, status: entry.phase }));
    } catch (error) {
      entry.phase = 'submission-error-review-required';
      entry.error = error.message;
      await save(`${output}/state.json`, state);
      throw error;
    }
    await save(`${output}/state.json`, state);
  }
}
async function status() {
  const state = await json(`${output}/state.json`);
  for (const [i, b] of state.batches.entries()) {
    if (!b.id) {
      console.log(JSON.stringify(b));
      continue;
    }
    const response = await api('batches/' + encodeURIComponent(b.id));
    b.phase = response.status;
    await save(`${output}/batch-${i + 1}.json`, response);
    console.log(
      JSON.stringify({
        model: b.model,
        id: b.id,
        status: b.phase,
        counts: response.request_counts,
        cost: response.usage?.cost,
        error: response.error,
      }),
    );
  }
  await save(`${output}/state.json`, state);
}
async function submitSonnetLow() {
  const state = await json(`${output}/state.json`);
  if (state.batches.some((b) => b.label === 'sonnet-low-only'))
    throw Error('LOW-only submission already exists; use status');
  const original = await json(`${output}/batch-1.json`);
  if (
    original.status !== 'failed' ||
    original.request_counts.completed !== 0 ||
    !original.error?.message?.includes('Reasoning is mandatory')
  )
    throw Error('Expected a failed validation with no completed requests');
  const payload = await json(`${output}/1-payload.json`);
  payload.requests = payload.requests.filter((r) => r.custom_id.endsWith('__low'));
  await verifyImages([payload], await json(`${root}/manifest.json`));
  const { data: key } = await api('key');
  const reserve =
    payload.requests.length * (10000 * batchModels[0].prompt + 3072 * batchModels[0].completion);
  // Leave headroom for the pending Terra batch as well as this corrected Sonnet batch.
  if (key.usage_monthly + reserve + 0.2536 > 0.9 || key.limit_remaining < reserve)
    throw Error('Insufficient budget headroom');
  const { data: models } = await api('models');
  const live = models.find((m) => m.id === payload.model + ':batch');
  if (
    !live ||
    Number(live.pricing.prompt) > batchModels[0].prompt ||
    Number(live.pricing.completion) > batchModels[0].completion
  )
    throw Error('Batch price changed');
  const entry = {
    model: payload.model,
    label: 'sonnet-low-only',
    phase: 'submitting',
    submitted_at: new Date().toISOString(),
    payload_sha256: sha(JSON.stringify(payload)),
  };
  state.batches.push(entry);
  await save(`${output}/state.json`, state);
  await save(`${output}/3-sonnet-low-payload.json`, payload);
  try {
    const response = await api('batches', { method: 'POST', body: JSON.stringify(payload) });
    entry.id = response.id;
    entry.phase = response.status;
    await save(`${output}/batch-3.json`, response);
  } catch (error) {
    entry.phase = 'submission-error-review-required';
    entry.error = error.message;
    await save(`${output}/state.json`, state);
    throw error;
  }
  await save(`${output}/state.json`, state);
  console.log(JSON.stringify(entry));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2];
  if (command === 'prepare') await prepare(process.argv[3]);
  else if (command === 'submit') await submit();
  else if (command === 'submit-sonnet-low') await submitSonnetLow();
  else if (command === 'status') await status();
  else
    throw Error(
      'Usage: node --env-file=.env scripts/nutrition5k-batch.js prepare <public-https-folder> | submit | status',
    );
}
