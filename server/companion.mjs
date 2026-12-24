import { InputError } from './catalog.mjs';
import { transaction } from './database.mjs';
import {
  createNote,
  getNote,
  legacyCaptureSceneId,
  linkLegacyCaptureScenes,
  noteRequestHash,
  object,
  ServiceError,
  validateContent,
} from './personal.mjs';

export const companionKeyPattern = /^companion:[0-9a-f-]{36}$/i;
export const recoveredCompanionHash = 'recovered-from-scene-id';
// Room for 25 full-size data URLs plus scene text and the JSON envelope.
export const companionBatchBytes = 13 * 1024 * 1024;
export const companionQuota = 100 * 1024 * 1024;
export function checkCompanionQuota(db, userId, extra = 0) {
  const used = db.prepare(
    'SELECT COALESCE(SUM(length(images)),0) used FROM companion_batches JOIN notes ON notes.id=note_id WHERE user_id=?',
  ).get(userId).used;
  if (used + extra > companionQuota) throw new InputError('私密截图已达到 100 MiB 配额');
}
export function validCompanionImage(image) {
  return (
    typeof image === 'string' &&
    image.length <= 512000 &&
    /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]*={0,2}$/.test(image)
  );
}

// Original catalog IDs are needed to verify the request after a restore remaps them.
export function companionHashParts(value, subjectId, episodeId) {
  if (typeof value !== 'string' || value.length > 1500) return null;
  const isDigest = (digest) =>
    typeof digest === 'string' && (digest === recoveredCompanionHash || /^[a-f0-9]{64}$/.test(digest));
  if (isDigest(value)) return [value, subjectId, episodeId];
  if (!value.startsWith('[')) return null;
  try {
    const parts = JSON.parse(value);
    if (
      Array.isArray(parts) && parts.length === 3 &&
      isDigest(parts[0]) &&
      parts.slice(1).every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200)
    ) return parts;
  } catch {}
  return null;
}

export function importCompanion(db, userId, input, onCreated) {
  object(input, ['id', 'subjectId', 'episodeId', 'rows']);
  if (
    !/^[0-9a-f-]{36}$/i.test(input.id) ||
    !Array.isArray(input.rows) ||
    !input.rows.length ||
    input.rows.length > 25
  )
    throw new InputError('无效的陪看记录批次');
  const scenes = [],
    images = [];
  const key = 'companion:' + input.id;

  for (const [index, row] of input.rows.entries()) {
    object(row, ['seconds', 'text', 'image', 'id']);
    if (
      !Number.isInteger(row.seconds) ||
      row.seconds < 0 ||
      row.seconds > 359999 ||
      typeof row.text !== 'string' ||
      row.text.length > 1000
    )
      throw new InputError('无效的时间点或笔记');
    const time = [
      Math.floor(row.seconds / 3600),
      Math.floor(row.seconds / 60) % 60,
      row.seconds % 60,
    ]
      .slice(row.seconds >= 3600 ? 0 : 1)
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    const sceneId = 'capture-' + input.id.toLowerCase() + '-' + index;
    scenes.push({ time, text: row.text, sceneId });
    if (row.image) {
      if (!validCompanionImage(row.image)) throw new InputError('截图格式不受支持');
      images.push({ time, image: row.image, sceneId });
    }
  }
  return transaction(db, () => {
    const previous = db.prepare(
      `SELECT k.resource_id, k.request_hash, b.images FROM idempotency_keys k
       LEFT JOIN companion_batches b ON b.note_id=k.resource_id WHERE k.user_id=? AND k.key=?`,
    ).get(userId, key);
    const json = JSON.stringify(images);
    if (previous) {
      const note = getNote(db, userId, previous.resource_id);
      const conflict = () => new ServiceError(409, '幂等键已用于其他内容');
      const hasBinding = (subjectId, episodeId) =>
        subjectId === input.subjectId && episodeId === input.episodeId;
      const hash = (entries, subjectId, episodeId) =>
        noteRequestHash(subjectId, episodeId, 'episode', validateContent({ scenes: entries }, 'episode'), 'private');
      const parts = companionHashParts(previous.request_hash, note.subjectId, note.episodeId);
      if (!parts) throw conflict();
      const [expected, subjectId, episodeId] = parts;
      if (!hasBinding(note.subjectId, note.episodeId) && !hasBinding(subjectId, episodeId))
        throw conflict();
      const digest = hash(scenes, subjectId, episodeId);
      if (expected === recoveredCompanionHash || digest === expected) {
        if (previous.images !== json) throw new InputError('该批次已使用其他截图同步');
        if (expected === recoveredCompanionHash) {
          const value = subjectId === note.subjectId && episodeId === note.episodeId
            ? digest : JSON.stringify([digest, subjectId, episodeId]);
          db.prepare('UPDATE idempotency_keys SET request_hash=? WHERE user_id=? AND key=?')
            .run(value, userId, key);
        }
      } else {
        // An unacknowledged 0.1.0 upload used the same key without scene IDs.
        const legacyScenes = scenes.map(({ time, text }) => ({ time, text }));
        const legacyImages = JSON.stringify(images.map(({ time, image }) => ({ time, image })));
        if (previous.images !== legacyImages || hash(legacyScenes, subjectId, episodeId) !== expected)
          throw conflict();
      }
      return note;
    }
    checkCompanionQuota(db, userId, json.length);
    const note = createNote(db, userId, {
      scope: 'episode',
      subjectId: input.subjectId,
      episodeId: input.episodeId,
      scenes,
      body: '',
      visibility: 'private',
      idempotencyKey: key,
    }, { updateProgress: false });
    db.prepare('INSERT INTO companion_batches VALUES(?,?)').run(note.id, json);
    onCreated?.();
    return getNote(db, userId, note.id);
  });
}
export function companionImages(db, userId, id, { currentScenesOnly = false } = {}) {
  const row = db
    .prepare(
      `SELECT b.images,d.scenes FROM notes n
       LEFT JOIN companion_batches b ON b.note_id=n.id
       LEFT JOIN note_drafts d ON d.note_id=n.id
       WHERE n.id=? AND n.user_id=? AND n.deleted_at IS NULL`,
    )
    .get(id, userId);
  if (!row) throw new ServiceError(404, '笔记不存在', 'NOT_FOUND');
  if (!row.images) return [];
  const attachments = JSON.parse(row.images);
  const images = attachments.map(({ sceneId, time, image }, index) => ({
    time,
    image,
    sceneId: sceneId || legacyCaptureSceneId(id, index),
  }));
  if (!currentScenesOnly) return images;
  const scenes = JSON.parse(row.scenes || '[]');
  const legacy = attachments.flatMap(({ sceneId, time }, index) =>
    sceneId ? [] : [{ index, time }],
  );
  linkLegacyCaptureScenes(scenes, id, legacy);
  const currentIds = new Set(scenes.map((scene) => scene.sceneId));
  return images.filter((image) => currentIds.has(image.sceneId));
}
