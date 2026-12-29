// Private lists live only as ciphertext on the backend. While unlocked, this store answers the
// same /lists and /tasks requests the app already makes, so the rest of the app treats private
// lists like any other; each change is encrypted here and saved as one opaque item.
import { encryptItem, decryptItem } from './vault.js';

const fail = (key) => {
  const error = Error(key);
  error.key = key;
  throw error;
};
const id = () => globalThis.crypto.randomUUID();
const now = () => new Date().toISOString();
const text = (value, max = 500, empty = false) => {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()))
    fail('invalidEntry');
  return value.trim();
};
// The same derived titles the server gives memos and table rows.
function withTitle(task) {
  if (task.kind === 'memo') task.title = task.note.slice(0, 500);
  else if (task.kind === 'table') task.title = task.cells.filter(Boolean).join(' | ').slice(0, 500);
  return task;
}

export function createPrivateStore(remote) {
  let key = null;
  const lists = new Map();
  const tasks = new Map();

  async function save(type, value) {
    await remote('/vault/items/' + value.id, 'PUT', {
      data: await encryptItem(key, value.id, { type, value }),
    });
  }
  const remove = (itemId) => remote('/vault/items/' + itemId, 'DELETE');
  const isList = (listId) => lists.has(listId);
  const ordered = () => [...tasks.values()].sort((a, b) => a.sortOrder - b.sortOrder);

  async function createList(data) {
    const list = {
      id: id(),
      name: data.listDate ? data.listDate.replaceAll('-', '/') : text(data.name, 100),
      pinned: 0,
      listDate: data.listDate || '',
      icon: '🔒',
      color: '#8a6fd1',
      private: true,
    };
    await save('list', list);
    lists.set(list.id, list);
    return list;
  }
  async function patchList(listId, data) {
    const next = { ...lists.get(listId) };
    if ('name' in data) next.name = text(data.name, 100);
    if ('icon' in data) next.icon = text(data.icon, 8, true);
    if ('color' in data) next.color = data.color;
    if ('pinned' in data) next.pinned = Number(data.pinned);
    await save('list', next);
    lists.set(listId, next);
    return next;
  }
  async function deleteList(listId) {
    const owned = [...tasks.values()].filter((t) => t.listId === listId);
    await remove(listId);
    lists.delete(listId);
    for (const t of owned) {
      await remove(t.id);
      tasks.delete(t.id);
    }
    return { deleted: true };
  }
  async function createTask(data) {
    const kind = data.kind || 'task';
    const task = withTitle({
      id: id(),
      listId: data.listId,
      kind,
      title: ['memo', 'table'].includes(kind) ? '' : text(data.title),
      completed: false,
      important: data.important === true,
      myDay: data.myDay || '',
      dueDate: data.dueDate || '',
      note: data.note || '',
      steps: [],
      cells: data.cells || [],
      createdAt: now(),
      // New entries go to the top, as on the server.
      sortOrder: Math.min(0, ...[...tasks.values()].map((t) => t.sortOrder)) - 1,
    });
    await save('task', task);
    tasks.set(task.id, task);
    return task;
  }
  async function patchTask(taskId, data) {
    const next = { ...tasks.get(taskId), ...data };
    if ('title' in data) next.title = text(data.title);
    if (!isList(next.listId)) fail('privateMove');
    withTitle(next);
    await save('task', next);
    tasks.set(taskId, next);
    return next;
  }
  async function deleteTask(taskId) {
    await remove(taskId);
    tasks.delete(taskId);
    return { deleted: true };
  }
  async function reorder({ id: sourceId, targetId, position }) {
    const rows = ordered().filter((t) => t.id !== sourceId);
    const source = tasks.get(sourceId);
    if (source.completed !== tasks.get(targetId).completed) fail('reorderMixedCompletion');
    rows.splice(
      rows.findIndex((t) => t.id === targetId) + (position === 'after' ? 1 : 0),
      0,
      source,
    );
    const changed = [];
    rows.forEach((t, i) => {
      if (t.sortOrder !== i + 1) changed.push({ ...t, sortOrder: i + 1 });
    });
    for (const t of changed) {
      await save('task', t);
      tasks.set(t.id, t);
    }
  }

  // stillCurrent: checked once the data is in, so a slow reload cannot undo a newer change.
  async function load(dataKey, stillCurrent = () => true) {
    const items = await remote('/vault/items');
    const opened = await Promise.all(
      items.map(async (item) => ({
        id: item.id,
        ...(await decryptItem(dataKey, item.id, item.data)),
      })),
    );
    if (!stillCurrent()) return false;
    key = dataKey;
    lists.clear();
    tasks.clear();
    for (const item of opened) (item.type === 'list' ? lists : tasks).set(item.id, item.value);
    // An entry whose list is gone (e.g. a failed delete) would be unreachable; show nothing.
    for (const t of tasks.values()) if (!isList(t.listId)) tasks.delete(t.id);
    return true;
  }

  return {
    get unlocked() {
      return !!key;
    },
    unlock: (dataKey) => load(dataKey),
    // Reads the items again, for changes made on another device.
    reload: (stillCurrent) => {
      const current = key;
      return load(current, () => key === current && stillCurrent());
    },
    lock() {
      key = null;
      lists.clear();
      tasks.clear();
    },
    ownsList: isList,
    ownsTask: (taskId) => tasks.has(taskId),
    // Text the server must not see, such as link previews of URLs written in private entries.
    mentions(value) {
      return [...tasks.values()].some((t) => `${t.title}\n${t.note}`.includes(value));
    },
    // Answers a request locally when it concerns private data; returns undefined otherwise.
    route(path, method, data) {
      if (!key) {
        if (path === '/lists' && method === 'POST' && data?.private) fail('vaultLocked');
        return;
      }
      const [route] = path.split('?');
      const list = route.match(/^\/lists\/([^/]+)$/)?.[1];
      const task = route.match(/^\/tasks\/([^/]+)$/)?.[1];
      if (route === '/lists' && method === 'POST' && data?.private) return createList(data);
      if (list && isList(list))
        return method === 'DELETE' ? deleteList(list) : patchList(list, data);
      if (route === '/tasks' && method === 'POST' && isList(data?.listId)) return createTask(data);
      if (task && tasks.has(task))
        return method === 'DELETE' ? deleteTask(task) : patchTask(task, data);
      if (task && method === 'PATCH' && isList(data?.listId)) fail('privateMove');
      if (route === '/tasks/reorder' && method === 'POST') {
        const mine = [data.id, data.targetId].filter((x) => tasks.has(x)).length;
        if (mine === 1) fail('privateMove');
        if (mine === 2)
          return reorder(data)
            .then(() => remote(path.replace('/reorder', '')))
            .then((rows) => [...rows, ...ordered()]);
      }
      if (route === '/ogp' && this.mentions(new URLSearchParams(path.split('?')[1]).get('url')))
        fail('privateLink');
    },
    // Adds the unlocked private data to what the server returned.
    merge(path, method, result) {
      if (!key || !Array.isArray(result)) return result;
      const [route] = path.split('?');
      if (route === '/lists' && method === 'GET') return [...result, ...lists.values()];
      // Reordering public entries answers with the whole list too.
      if (route === '/tasks' || route === '/tasks/reorder') return [...result, ...ordered()];
      return result;
    },
  };
}
