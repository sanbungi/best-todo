import { t } from './i18n.js';

// Re-encode to remove metadata and bound image size and image-token consumption.
export async function mealPhoto(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob) throw Error('写真を読み込めませんでした');
    return blob;
  } finally {
    bitmap.close();
  }
}
const plain = (text) => String(text).replace(/[\r\n|\[\]<>`*_#!]/g, ' ');
export const mealTitle = (now = new Date()) =>
  t('mealTitle', { month: now.getMonth() + 1, day: now.getDate(), hour: now.getHours() });
// Body of a meal document: the photo plus the fixed Markdown format. Without an estimate
// (no key, AI off, or a failed call) the table is left blank to fill in by hand.
export function mealDocument(imageUrl, result = null) {
  const foods = result?.foods ?? [
    { name: '', weight_g: '', kcal: '', protein_g: '', fat_g: '', carbs_g: '' },
  ];
  const kcal = result ? Math.round(result.foods.reduce((sum, f) => sum + f.kcal, 0)) : '';
  const headings = [
    t('mealFood'),
    t('mealWeight'),
    'kcal',
    t('mealProtein'),
    t('mealFat'),
    t('mealCarbs'),
  ];
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const lines = [
    `![${t('mealPhotoAlt')}](${imageUrl})`,
    '',
    t(result ? 'mealNoteEstimate' : 'mealNoteManual'),
    '',
    row(headings),
    row(headings.map(() => '---')),
    ...foods.map((f) => row([plain(f.name), f.weight_g, f.kcal, f.protein_g, f.fat_g, f.carbs_g])),
    '',
    t('mealTotal', { kcal }),
    '',
    `${t('mealAssumptions')}: ${result ? plain(result.assumptions) : ''}`,
    '',
  ];
  if (result)
    lines.push(
      t('mealModelCost', {
        model: plain(result.model),
        cost: typeof result.cost === 'number' ? '$' + result.cost.toFixed(6) : t('versionUnknown'),
      }),
      '',
    );
  return lines.join('\n');
}
