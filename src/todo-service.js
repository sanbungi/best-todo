import { entryKind, entryCells, completable } from './entry-validation.js';

/** Shared task/list operations used by both REST and MCP transports. */
export function createTodoService({
  db,
  cleanText,
  cleanNote,
  date,
  listExists,
  fail,
  randomUUID,
  decode,
}) {
  function createList(b) {
    const listDate = 'listDate' in b ? date(b.listDate) : '';
    const item = {
      id: randomUUID(),
      name: listDate ? listDate.replaceAll('-', '/') : cleanText(b.name, 'listName', 100),
    };
    db.prepare('INSERT INTO lists (id,name,listDate,meal) VALUES (?,?,?,?)').run(
      item.id,
      item.name,
      listDate,
      b.meal === true ? 1 : 0,
    );
    return db.prepare('SELECT * FROM lists WHERE id=?').get(item.id);
  }
  function updateList(id, b) {
    listExists(id);
    const next = { ...db.prepare('SELECT * FROM lists WHERE id=?').get(id) };
    if ('name' in b) next.name = cleanText(b.name, 'listName', 100);
    if ('icon' in b) next.icon = cleanText(b.icon, 'icon', 8, true);
    if ('color' in b) {
      if (typeof b.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(b.color))
        fail(400, 'invalidColor');
      next.color = b.color;
    }
    if ('pinned' in b) {
      if (typeof b.pinned !== 'boolean') fail(400, 'invalidPinned');
      next.pinned = Number(b.pinned);
    }
    if ('meal' in b) {
      if (typeof b.meal !== 'boolean') fail(400, 'invalidMeal');
      next.meal = Number(b.meal);
    }
    db.prepare('UPDATE lists SET name=?,icon=?,color=?,pinned=?,meal=? WHERE id=?').run(
      next.name,
      next.icon,
      next.color,
      next.pinned,
      next.meal,
      id,
    );
    return next;
  }
  function createEntry(b) {
    const listId = cleanText(b.listId, 'listId');
    listExists(listId);
    const kind = entryKind(b.kind);
    const cells = entryCells(b.cells ?? [], kind);
    const note = cleanNote(b.note ?? '', kind);
    const title =
      kind === 'memo'
        ? note.slice(0, 500)
        : kind === 'table'
          ? cells.filter(Boolean).join(' | ').slice(0, 500)
          : cleanText(b.title, 'title');
    const id = randomUUID();
    db.prepare(
      'INSERT INTO tasks (id,listId,title,important,myDay,dueDate,createdAt,kind,cells,note) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      listId,
      title,
      b.important === true ? 1 : 0,
      date(b.myDay ?? ''),
      date(b.dueDate ?? ''),
      new Date().toISOString(),
      kind,
      JSON.stringify(cells),
      note,
    );
    db.prepare(
      'UPDATE tasks SET sortOrder=(SELECT MIN(COALESCE(MIN(sortOrder),0),0)-1 FROM tasks) WHERE id=?',
    ).run(id);
    return decode(db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
  }
  function updateEntry(id, b) {
    const old = decode(db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
    if (!old) fail(404, 'taskNotFound');
    const next = { ...old };
    if ('kind' in b && b.kind !== old.kind) {
      if (old.kind !== 'task' || b.kind !== 'doc') fail(400, 'kindChange');
      next.kind = 'doc';
    }
    for (const key of Object.keys(b)) {
      if (key === 'kind') continue;
      if (key === 'note') next.note = cleanNote(b.note, next.kind);
      else if (['title', 'listId'].includes(key)) next[key] = cleanText(b[key], key);
      else if (['completed', 'important'].includes(key)) {
        if (typeof b[key] !== 'boolean') fail(400, 'booleanRequired');
        next[key] = b[key];
      } else if (key === 'dueDate' || key === 'myDay') next[key] = date(b[key]);
      else if (key === 'cells') next.cells = entryCells(b.cells, old.kind);
      else if (key === 'steps') {
        if (!Array.isArray(b.steps) || b.steps.length > 100) fail(400, 'invalidSteps');
        next.steps = b.steps.map((s) => {
          if (!s || typeof s.completed !== 'boolean') fail(400, 'invalidSteps');
          return {
            id: cleanText(s.id, 'id', 100),
            title: cleanText(s.title, 'step'),
            completed: s.completed,
          };
        });
      } else fail(400, 'unsupportedField');
    }
    listExists(next.listId);
    if (next.kind === 'memo') {
      next.note = cleanText(next.note, 'note', 10000);
      next.title = next.note.slice(0, 500);
    }
    if (next.kind === 'table') next.title = next.cells.filter(Boolean).join(' | ').slice(0, 500);
    if (!completable(next.kind) && next.completed) fail(400, 'onlyTasksComplete');
    db.prepare(
      'UPDATE tasks SET kind=?,listId=?,title=?,completed=?,important=?,myDay=?,dueDate=?,note=?,steps=?,cells=? WHERE id=?',
    ).run(
      next.kind,
      next.listId,
      next.title,
      +next.completed,
      +next.important,
      next.myDay,
      next.dueDate,
      next.note,
      JSON.stringify(next.steps),
      JSON.stringify(next.cells),
      id,
    );
    return next;
  }
  function reorderEntry(id, targetId, position) {
    if (!['before', 'after'].includes(position) || id === targetId) fail(400, 'invalidMoveTarget');
    const rows = db.prepare('SELECT * FROM tasks ORDER BY sortOrder,rowid').all();
    const source = rows.find((r) => r.id === id),
      target = rows.find((r) => r.id === targetId);
    if (!source || !target) fail(404, 'itemNotFound');
    if (source.completed !== target.completed) fail(400, 'reorderMixedCompletion');
    const ordered = rows.filter((r) => r.id !== id);
    ordered.splice(
      ordered.findIndex((r) => r.id === targetId) + (position === 'after' ? 1 : 0),
      0,
      source,
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      const update = db.prepare('UPDATE tasks SET sortOrder=? WHERE id=?');
      ordered.forEach((row, i) => {
        row.sortOrder = i + 1;
        update.run(row.sortOrder, row.id);
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return ordered.map(decode);
  }
  return { createList, updateList, createEntry, updateEntry, reorderEntry };
}
