import { fail } from './watchlist-common.mjs';
import { randomUUID } from 'node:crypto';
import { InputError } from './catalog.mjs';
import { companionBatchBytes, companionQuota } from './companion.mjs';
import { object, ServiceError } from './personal.mjs';

// These buffers are deliberately outside SQLite. A restart discards an unfinished
// upload. Only restoreUpload may write the assembled file, in one transaction.
const lifetime = 15 * 60_000;
const unavailable = (scope) => {
  if (scope) fail(409, 'WL_UPLOAD_EXPIRED', '截图上传已过期或不完整，请重新预检。');
  throw new ServiceError(409, '截图上传已过期或不完整，请重新预检。');
};
export function restoreParts() {
  const active = new Map();
  let reserved = 0;
  function drop(id) {
    const item = active.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    reserved -= item.size;
    active.delete(id);
  }
  function find(me, id, scope) {
    const item = active.get(id);
    if (!item || item.user !== me.userId || item.session !== me.sessionId) unavailable(scope);
    if (item.scope !== scope) fail(409, 'WL_UPLOAD_EXPIRED', '恢复范围已改变，请重新上传。');
    if (item.expires <= Date.now()) {
      drop(id);
      unavailable(scope);
    }
    return item;
  }
  function touch(id, item) {
    clearTimeout(item.timer);
    item.expires = Date.now() + lifetime;
    item.timer = setTimeout(() => drop(id), lifetime);
    item.timer.unref();
  }
  function receive(me, body) {
    object(body, ['upload', 'cancel', 'start', 'batches', 'scope']);
    if (body.scope !== undefined && !['personal', 'all'].includes(body.scope))
      fail(400, 'WL_SCOPE_REQUIRED', '请选择恢复范围。');
    const { upload, start, batches } = body;
    if (body.cancel === true) {
      find(me, upload, body.scope);
      drop(upload);
      return { cancelled: true };
    }
    const item =
      upload === undefined
        ? {
            scope: body.scope,
            user: me.userId,
            session: me.sessionId,
            parts: [],
            ids: new Set(),
            size: 0,
            bytes: 0,
          }
        : find(me, upload, body.scope);
    if (item.previewed || start !== item.parts.length) unavailable();
    if (
      !Array.isArray(batches) ||
      !batches.length ||
      batches.length > 1000 ||
      start + batches.length > 100000
    )
      throw new InputError('无效的截图分批');
    const ids = new Set();
    let bytes = 0;
    for (const row of batches) {
      object(row, ['note_id', 'images']);
      const { note_id: id, images } = row;
      if (
        typeof id !== 'string' ||
        !id ||
        id.length > 200 ||
        item.ids.has(id) ||
        ids.has(id) ||
        typeof images !== 'string' ||
        Buffer.byteLength(images) > companionBatchBytes
      )
        throw new InputError('无效或重复的截图批次');
      ids.add(id);
      bytes += Buffer.byteLength(images);
    }
    if (item.bytes + bytes > companionQuota)
      throw new ServiceError(413, '备份截图超过 100 MiB，请保留原文件。');
    const size = bytes + batches.length * 1024;
    if (reserved + size > 128 * 1024 * 1024 || (upload === undefined && active.size >= 16))
      throw new ServiceError(503, '其他备份正在上传，请稍后重新预检。');
    const id = upload ?? randomUUID();
    for (const row of batches) {
      item.ids.add(row.note_id);
      item.parts.push({ note_id: row.note_id, images: Buffer.from(row.images) });
    }
    reserved += size;
    item.size += size;
    item.bytes += bytes;
    active.set(id, item);
    touch(id, item);
    return { upload: id, next: item.parts.length };
  }

  function restore(me, payload, run) {
    if (payload.upload === undefined) return run(payload);
    const item = find(me, payload.upload, payload.scope);
    const data = payload.backup?.data;
    const rows = data?.companionBatches;
    if (
      !Array.isArray(rows) ||
      rows.length !== item.parts.length ||
      (!payload.dryRun && !item.previewed)
    )
      unavailable(payload.scope);
    for (const [i, row] of rows.entries()) {
      object(row, ['note_id']);
      if (row.note_id !== item.parts[i].note_id) unavailable(payload.scope);
    }
    const companionBatches = item.parts.map(({ note_id, images }) => ({
      note_id,
      images: images.toString(),
    }));
    const result = run({
      ...payload,
      backup: { ...payload.backup, data: { ...data, companionBatches } },
    });
    if (payload.dryRun) {
      item.previewed = true;
      touch(payload.upload, item);
    } else drop(payload.upload);
    return result;
  }
  return { receive, restore, close: () => active.forEach((_, id) => drop(id)) };
}
