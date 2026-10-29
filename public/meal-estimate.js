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
export function mealMarkdown(result) {
  const total = result.foods.reduce((sum, food) => sum + food.kcal, 0);
  return `\n## 食事記録 ${new Date().toLocaleString('ja-JP')}\n\nAIによる概算です。量・数値を確認して修正してください。\n\n| 食品 | 量(g) | kcal | たんぱく質(g) | 脂質(g) | 炭水化物(g) |\n| --- | --- | --- | --- | --- | --- |\n${result.foods.map((f) => `| ${plain(f.name)} | ${f.weight_g} | ${f.kcal} | ${f.protein_g} | ${f.fat_g} | ${f.carbs_g} |`).join('\n')}\n\n合計（推定時）: ${Math.round(total)} kcal\n\n前提: ${plain(result.assumptions)}\n\nモデル: ${plain(result.model)} / API費用: ${typeof result.cost === 'number' ? '$' + result.cost.toFixed(6) : '不明'}\n`;
}
export const mealTitle = (now = new Date()) =>
  `${now.getMonth() + 1}月${now.getDate()}日-${now.getHours()}時の食事`;
// Body of a meal document: the photo plus the fixed Markdown format. Without an estimate
// (no key, AI off, or a failed call) the table is left blank to fill in by hand.
export function mealDocument(imageUrl, result = null) {
  const foods = result?.foods ?? [
    { name: '', weight_g: '', kcal: '', protein_g: '', fat_g: '', carbs_g: '' },
  ];
  const total = result ? Math.round(result.foods.reduce((sum, f) => sum + f.kcal, 0)) : '';
  return `![食事の写真](${imageUrl})\n\n${result ? 'AIによる概算です。量・数値を確認して修正してください。' : '手動で記録します。'}\n\n| 食品 | 量(g) | kcal | たんぱく質(g) | 脂質(g) | 炭水化物(g) |\n| --- | --- | --- | --- | --- | --- |\n${foods.map((f) => `| ${plain(f.name)} | ${f.weight_g} | ${f.kcal} | ${f.protein_g} | ${f.fat_g} | ${f.carbs_g} |`).join('\n')}\n\n合計（記録時）: ${total} kcal\n\n前提: ${result ? plain(result.assumptions) : ''}\n${result ? `\nモデル: ${plain(result.model)} / API費用: ${typeof result.cost === 'number' ? '$' + result.cost.toFixed(6) : '不明'}\n` : ''}`;
}
