// API error messages. Errors carry a key so each response can use the client's language;
// clients that send no Accept-Language keep getting Japanese, as before.
const catalog = {
  ja: {
    invalidField: '{field}が不正です',
    invalidDate: '日付が不正です',
    payloadTooLarge: 'データが大きすぎます',
    invalidJson: 'JSONが不正です',
    demoLimit: 'デモ環境の上限に達しました。リセットまでお待ちください',
    listNotFound: 'リストがありません',
    originNotAllowed: 'このアクセス元は許可されていません',
    apiNotFound: 'APIが見つかりません',
    demoSessionLocked: 'デモ環境ではセッション設定を変更できません',
    sessionTtlRange: 'ログイン維持時間は1〜8760時間で指定してください',
    importCount: '1〜10000件の項目を指定してください',
    invalidItem: '項目が不正です',
    invalidFlags: '完了・重要の値が不正です',
    invalidSteps: 'ステップが不正です',
    importRow: '{row}行目: {cause}',
    invalidColor: '色が不正です',
    invalidPinned: 'ピン留めの値が不正です',
    invalidMoveTarget: '移動先が不正です',
    itemNotFound: '項目がありません',
    reorderMixedCompletion: '完了状態が同じ項目の間で並べ替えてください',
    taskNotFound: 'タスクがありません',
    booleanRequired: '真偽値が必要です',
    unsupportedField: '未対応のフィールドです',
    onlyTasksComplete: '完了にできるのはタスクとドキュメントだけです',
    kindChange: 'ドキュメントにできるのはタスクだけです',
    serverError: 'サーバーエラーが発生しました',
    tooManyAttempts: 'しばらく待って再試行してください',
    badCredentials: 'ユーザー名またはパスワードが違います',
    loginRequired: 'ログインしてください',
    invalidKind: '種類はタスク・メモ・表・ドキュメントのいずれかにしてください',
    tableColumnCount: '表の列数は1〜20列にしてください',
    cellsOnlyForTables: '列を保存できるのは表モードだけです',
    cellTooLong: '各列は500文字以内で入力してください',
    cellsEmpty: '少なくとも1列に内容を入力してください',
    unsupportedImage: 'PNG・JPEG・GIF・WebP の画像を指定してください',
    imageNotFound: '画像がありません',
    invalidUrl: 'URLが不正です',
    passkeyFailed: 'パスキーを確認できませんでした',
    passkeyExpired: '有効期限が切れました。アプリからもう一度やり直してください',
    passkeyRedirect: 'アプリへの戻り先が許可されていません。CORS_ORIGINS を確認してください',
    passkeyNotFound: 'このパスキーは登録されていません',
    passkeyUnsupported: 'このパスキーの種類には対応していません',
    passkeyExists: 'このパスキーはすでに登録されています',
    passkeyLimit: '登録できるパスキーは20件までです',
    passkeyDemo: 'デモ環境ではパスキーを登録・削除できません',
    invalidKeyring: '鍵情報が不正です',
    vaultNotSet: 'プライベートリストのパスワードが未設定です',
    vaultChanged: '別の端末でパスワードが変更されました。もう一度やり直してください',
    wrongSecret: 'パスワードまたはリカバリーキーが違います',
    vaultDemo: 'デモ環境ではプライベートリストを使えません',
    vaultFull: '保存できる暗号化データの上限に達しました',
    invalidMeal: '食事リストの値が不正です',
    mealDemo: 'デモ環境ではAI推論を使えません',
    mealModel: '未対応のモデルです',
    mealNoKey: 'OPENROUTER_API_KEY をサーバーに設定してください',
    mealBusy: '推定中です。完了してから再試行してください',
    mealProvider: 'OpenRouter エラー ({status})。キー・残高・利用上限を確認してください',
    mealKeyLimit: '専用OpenRouterキーに月額上限 $0.90 以下・リセット monthly を設定してください',
    mealBudget: '今月のAI予算の残りが $0.01 未満です。来月まで待ってください',
    mealUnreadable: '推定結果を読み取れませんでした。再試行には料金がかかります',
    mealInvalid: '推定結果の形式が不正です',
    mealNoFood: '食べ物を確認できませんでした。料理が見える写真を選んでください',
  },
  en: {
    invalidField: 'Invalid {field}',
    invalidDate: 'Invalid date',
    payloadTooLarge: 'The request is too large',
    invalidJson: 'Invalid JSON',
    demoLimit: 'The demo limit has been reached. Please wait for the next reset',
    listNotFound: 'List not found',
    originNotAllowed: 'This origin is not allowed',
    apiNotFound: 'API not found',
    demoSessionLocked: 'Session settings cannot be changed in the demo',
    sessionTtlRange: 'Session length must be between 1 and 8760 hours',
    importCount: 'Provide between 1 and 10000 items',
    invalidItem: 'Invalid item',
    invalidFlags: 'Invalid completed or important value',
    invalidSteps: 'Invalid steps',
    importRow: 'Row {row}: {cause}',
    invalidColor: 'Invalid color',
    invalidPinned: 'Invalid pinned value',
    invalidMoveTarget: 'Invalid move target',
    itemNotFound: 'Item not found',
    reorderMixedCompletion:
      'Items can only be reordered among items with the same completion state',
    taskNotFound: 'Task not found',
    booleanRequired: 'A boolean value is required',
    unsupportedField: 'Unsupported field',
    onlyTasksComplete: 'Only tasks and docs can be completed',
    kindChange: 'Only tasks can be turned into docs',
    serverError: 'A server error occurred',
    tooManyAttempts: 'Too many attempts. Please wait and try again',
    badCredentials: 'Incorrect username or password',
    loginRequired: 'Please sign in',
    invalidKind: 'Kind must be task, memo, table or doc',
    tableColumnCount: 'Tables must have between 1 and 20 columns',
    cellsOnlyForTables: 'Only tables can have columns',
    cellTooLong: 'Each column must be 500 characters or fewer',
    cellsEmpty: 'Fill in at least one column',
    unsupportedImage: 'Use a PNG, JPEG, GIF or WebP image',
    imageNotFound: 'Image not found',
    invalidUrl: 'Invalid URL',
    passkeyFailed: 'The passkey could not be verified',
    passkeyExpired: 'This request has expired. Start again from the app',
    passkeyRedirect: 'The return address to the app is not allowed. Check CORS_ORIGINS',
    passkeyNotFound: 'This passkey is not registered',
    passkeyUnsupported: 'This kind of passkey is not supported',
    passkeyExists: 'This passkey is already registered',
    passkeyLimit: 'You can register up to 20 passkeys',
    passkeyDemo: 'Passkeys cannot be added or removed in the demo',
    invalidKeyring: 'Invalid keyring',
    vaultNotSet: 'No password has been set for private lists',
    vaultChanged: 'The password was changed on another device. Please try again',
    wrongSecret: 'Incorrect password or recovery key',
    vaultDemo: 'Private lists are not available in the demo',
    vaultFull: 'The limit for encrypted data has been reached',
    invalidMeal: 'Invalid meal list value',
    mealDemo: 'AI estimates are not available in the demo',
    mealModel: 'Unsupported model',
    mealNoKey: 'Set OPENROUTER_API_KEY on the server',
    mealBusy: 'An estimate is already running. Try again when it finishes',
    mealProvider: 'OpenRouter error ({status}). Check the key, balance and limits',
    mealKeyLimit: 'Give the dedicated OpenRouter key a limit of $0.90 or less with a monthly reset',
    mealBudget: 'Less than $0.01 of this month’s AI budget is left. Wait until next month',
    mealUnreadable: 'The estimate could not be read. Trying again costs money',
    mealInvalid: 'The estimate came back in an invalid format',
    mealNoFood: 'No food was found. Choose a photo that shows the meal',
  },
};
const fields = {
  ja: {
    listName: 'リスト名',
    note: 'メモ',
    title: 'タスク名',
    step: 'ステップ',
    icon: 'アイコン',
    sourceId: '移動する項目ID',
    targetId: '移動先の項目ID',
    listId: 'リストID',
    id: 'ID',
  },
  en: {
    listName: 'list name',
    note: 'note',
    title: 'task name',
    step: 'step',
    icon: 'icon',
    sourceId: 'item ID to move',
    targetId: 'target item ID',
    listId: 'list ID',
    id: 'ID',
  },
};

function format(lang, key, params = {}) {
  const values = { ...params };
  if (values.field) values.field = fields[lang][values.field] ?? values.field;
  if (values.cause) values.cause = describe(values.cause, lang);
  return catalog[lang][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
}

export function apiError(status, key, params) {
  return Object.assign(new Error(format('ja', key, params)), { status, key, params });
}

export function describe(error, lang) {
  return error.key ? format(lang, error.key, error.params) : error.message;
}

// Takes the first supported language in the client's preference order.
export function requestLanguage(header = '') {
  for (const part of header.split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase();
    if (tag.startsWith('ja')) return 'ja';
    if (tag.startsWith('en')) return 'en';
  }
  return 'ja';
}

export function serverError(lang) {
  return catalog[lang].serverError;
}
