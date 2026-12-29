import { ApiError } from './api';
import type { PersonalV3, Archive, Plan, PersonalPreviewDelta, SplitExport } from './watchlistsApi';

function requireValid(value: unknown): asserts value {
  if (!value)
    throw new ApiError(400, '片单备份内容或文件清单不完整，请保留原件。', 'WL_UNSUPPORTED');
}
function fields(value: unknown, keys: string[]) {
  requireValid(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
}
const validId = (v: string) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v);
const validDate = (v: string) =>
  typeof v === 'string' &&
  v.length <= 30 &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) &&
  Date.parse(v) >= 0;
const text = (v: string, length: number) =>
  typeof v === 'string' && !v.includes('\0') && [...v].length <= length;

// An archive contains no personal records, session state or arbitrary metadata.
// Check every reference before the first upload, including list-only titles.
export function validateArchive(value: unknown): asserts value is Archive {
  fields(value, ['format', 'version', 'owner', 'exportedAt', 'data']);
  const file = value as Archive;
  requireValid(
    file.format === 'paper-screen-watchlists' &&
      file.version === 1 &&
      validId(file.owner) &&
      validDate(file.exportedAt),
  );
  fields(file.data, ['subjects', 'watchlists']);
  const { subjects, watchlists } = file.data;
  requireValid(
    Array.isArray(subjects) &&
      subjects.length <= 20000 &&
      Array.isArray(watchlists) &&
      watchlists.length <= 100,
  );
  const refs = new Set<string>(),
    external = new Set<number>(),
    used = new Set<string>(),
    lists = new Set<string>();
  for (const s of subjects) {
    fields(s, ['id', 'bangumi_id', 'label']);
    requireValid(
      typeof s.id === 'string' &&
        /^s[1-9][0-9]{0,4}$/.test(s.id) &&
        Number(s.id.slice(1)) <= subjects.length &&
        Number.isInteger(s.bangumi_id) &&
        s.bangumi_id > 0 &&
        s.bangumi_id <= 2147483647 &&
        text(s.label, 80) &&
        !refs.has(s.id) &&
        !external.has(s.bangumi_id),
    );
    refs.add(s.id);
    external.add(s.bangumi_id);
  }
  let members = 0;
  for (const list of watchlists) {
    fields(list, [
      'id',
      'name',
      'description',
      'mascot',
      'pinned',
      'createdAt',
      'updatedAt',
      'subjectIds',
    ]);
    requireValid(
      validId(list.id) &&
        !lists.has(list.id) &&
        text(list.name, 24) &&
        list.name.trim() &&
        text(list.description, 90) &&
        ['momo', 'lemon', 'matcha', 'taro', 'soda', 'orange', 'milk', 'cocoa'].includes(
          list.mascot,
        ) &&
        typeof list.pinned === 'boolean' &&
        validDate(list.createdAt) &&
        validDate(list.updatedAt) &&
        Date.parse(list.updatedAt) >= Date.parse(list.createdAt) &&
        Array.isArray(list.subjectIds),
    );
    lists.add(list.id);
    members += list.subjectIds.length;
    requireValid(members <= 20000 && new Set(list.subjectIds).size === list.subjectIds.length);
    for (const id of list.subjectIds) {
      requireValid(refs.has(id));
      used.add(id);
    }
  }
  requireValid(
    used.size === refs.size && new Blob([JSON.stringify(file)]).size <= 16 * 1024 * 1024,
  );
}

type Preview = Plan | PersonalPreviewDelta;
function approval(p: Preview): p is Preview & { canConfirm: true } {
  return (
    p?.canConfirm === true &&
    p.localOnly === true &&
    p.syncCount === 0 &&
    Array.isArray(p.sync) &&
    !p.sync.length &&
    typeof p.token === 'string' &&
    p.token.length > 0 &&
    p.token.length <= 4096 &&
    validDate(p.expiresAt) &&
    Date.parse(p.expiresAt) > Date.now()
  );
}
function stale(): never {
  throw new ApiError(409, '恢复预检不一致或已失效，请重新预检。', 'WL_PLAN_STALE');
}
export function assertRestorable(
  p: Preview,
  skipped: number[] = [],
): asserts p is Preview & { canConfirm: true } {
  if (!approval(p)) stale();
  if (p.scope === 'personal') {
    if (skipped.length || 'watchlists' in p) stale();
    return;
  }
  const inner = p.scope === 'all' ? p.watchlists : p;
  if (
    !approval(inner) ||
    inner.scope !== 'watchlists' ||
    inner.token !== p.token ||
    inner.expiresAt !== p.expiresAt
  )
    stale();
  const missing = inner.missing.map((row) => row.bangumiId).sort((a, b) => a - b);
  const authorized = inner.skipMissing ?? [];
  if (
    missing.length !== inner.missingSubjects ||
    missing.length !== skipped.length ||
    authorized.length !== skipped.length ||
    missing.some(
      (id, i) =>
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        id === missing[i - 1] ||
        id !== authorized[i] ||
        id !== skipped[i],
    )
  )
    stale();
}

// Return exactly the verified bytes. Never serialize the original objects again
// after awaiting the digest; the caller could have changed them in the meantime.
export async function verifySplit(input: SplitExport, expectedOwner: string) {
  fields(input, ['format', 'version', 'omitted', 'manifest', 'personal', 'watchlists']);
  requireValid(
    input.format === 'paper-screen-split' &&
      input.version === 1 &&
      Array.isArray(input.omitted) &&
      !input.omitted.length,
  );
  const { personal, watchlists } = input;
  const manifest = structuredClone(input.manifest);
  fields(manifest, ['owner', 'exportedAt', 'files']);
  requireValid(
    validId(expectedOwner) &&
      manifest.owner === expectedOwner &&
      validDate(manifest.exportedAt) &&
      Array.isArray(manifest.files) &&
      manifest.files.length === 2,
  );
  validateArchive(watchlists);
  requireValid(
    personal?.format === 'paper-screen-personal' &&
      personal.version === 2 &&
      personal.data &&
      !('watchlists' in personal.data) &&
      [
        'subjects',
        'episodes',
        'notes',
        'drafts',
        'revisions',
        'collections',
        'progress',
        'watches',
        'ratings',
      ].every((k) => Array.isArray(personal.data[k])),
  );
  const parts = [personal, watchlists].map((file, index) => {
    const row = manifest.files[index];
    fields(row, ['kind', 'bytes', 'sha256']);
    requireValid(
      row.kind === (index === 0 ? 'personal' : 'watchlists') &&
        file.owner === expectedOwner &&
        file.exportedAt === manifest.exportedAt,
    );
    const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
    requireValid(blob.size === row.bytes && blob.size <= (index === 0 ? 128 : 16) * 1024 * 1024);
    return blob;
  });
  for (const [i, blob] of parts.entries()) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    requireValid(hex === manifest.files[i].sha256);
  }
  return {
    personal: parts[0],
    watchlists: parts[1],
    manifest: new Blob([JSON.stringify(manifest)], { type: 'application/json' }),
  };
}

// Re-key the exact set referenced by the lists. Do not upload the rest of
// the backup when the user selected watchlists only.
export function extractWatchlists(file: PersonalV3): Archive {
  requireValid(
    file?.format === 'paper-screen-personal' &&
      file.version === 3 &&
      Array.isArray(file.data?.watchlists) &&
      Array.isArray(file.data.subjects),
  );
  const { subjects, watchlists } = file.data;
  requireValid(watchlists.length <= 100);
  const ids = new Set<string>();
  let total = 0;
  for (const w of watchlists) {
    requireValid(Array.isArray(w?.subjectIds));
    total += w.subjectIds.length;
    requireValid(total <= 20000);
    for (const k of w.subjectIds) {
      requireValid(validId(k));
      ids.add(k);
    }
  }
  const refs = new Map<string, string>(),
    seen = new Set<string>(),
    external = new Set<number>();
  const mapped: Archive['data']['subjects'] = [];
  for (const s of subjects) {
    requireValid(
      validId(s?.id) &&
        !seen.has(s.id) &&
        Number.isSafeInteger(s.bangumi_id) &&
        s.bangumi_id > 0 &&
        !external.has(s.bangumi_id),
    );
    seen.add(s.id);
    external.add(s.bangumi_id);
    if (!ids.has(s.id)) continue;
    requireValid((s.nsfw === 0 || s.nsfw === 1) && text(s.name, 1000) && text(s.name_cn, 1000));
    const id = 's' + (mapped.length + 1);
    refs.set(s.id, id);
    mapped.push({
      id,
      bangumi_id: s.bangumi_id,
      label: s.nsfw ? '' : [...(s.name_cn || s.name)].slice(0, 80).join(''),
    });
  }
  requireValid(refs.size === ids.size);
  const archive: Archive = {
    format: 'paper-screen-watchlists',
    version: 1,
    owner: file.owner,
    exportedAt: file.exportedAt,
    data: {
      subjects: mapped,
      watchlists: watchlists.map((w) => ({
        ...w,
        subjectIds: w.subjectIds.map((k) => refs.get(k)!),
      })),
    },
  };
  validateArchive(archive);
  return archive;
}
