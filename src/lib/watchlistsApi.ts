import { api, ApiError, UPLOAD_TIMEOUT_MS, type AccountScope } from './api';
import { prepareRestoreFile } from './restoreFile';
import {
  assertRestorable,
  validateArchive,
  extractWatchlists,
  verifySplit,
} from './watchlistBackup';
export {
  assertRestorable,
  validateArchive,
  verifySplit,
  extractWatchlists,
} from './watchlistBackup';

export type Capabilities = {
  contract: 1;
  revision: '1.1.2';
  maxSubjects: number;
  maxLists: number;
  maxListsPerUser: number;
  maxMembersPerUser: number;
  maxArchiveBytes: number;
  undoSeconds: number;
  receiptHours: number;
} & (
  | { mode: 'enabled'; canExport: true; canRestore: true }
  | { mode: 'off' | 'readOnly'; canExport: boolean; canRestore: false }
);

export type Mascot = 'momo' | 'lemon' | 'matcha' | 'taro' | 'soda' | 'orange' | 'milk' | 'cocoa';
export type WatchStatus = 'wish' | 'doing' | 'done' | 'hold' | 'dropped' | 'unmarked';
export type Cover = {
  id: string;
  restricted: false;
  bangumi_id: number;
  name: string;
  name_cn: string;
  image_url: string | null;
};
export type VisibleItem = Cover & {
  air_date: string | null;
  platform: string;
  score: number | null;
  status: WatchStatus;
  totalEpisodes: number | null;
  tags: string[];
};
export type Tile = VisibleItem | { id: string; restricted: true };
export type MembershipList = {
  id: string;
  name: string;
  mascot: Mascot;
  pinned: boolean;
  version: number;
  total: number;
};
export type Watchlist = MembershipList & {
  description: string;
  updatedAt: string;
  wish: number;
  done: number;
  covers: Cover[];
};
type Page<T> = { page: number; limit: number; items: T[]; total: number };
type Search = { q?: string; page?: number; limit?: number };
export type Query = Search & { sort?: 'updated' | 'size' | 'name' };
export type Lists = Page<Watchlist>;
export type PickQuery = {
  q?: string;
  status?: WatchStatus;
  category?: string;
  year?: number;
  episodes?: '1-12' | '13-24' | '25+';
  tags?: string[];
};
export type ItemsQuery = Search & PickQuery & { sort?: 'added' | 'score' | 'date' | 'name' };
export type Results = Page<Tile> & {
  list: Watchlist;
  statusCounts: Record<WatchStatus, number>;
  facets: { categories: string[]; years: number[]; tags: { tag: string; count: number }[] };
};
export type PickResult = { item: VisibleItem | null; eligible: number; version: number };
export type CandidatesQuery = Search & { status?: WatchStatus };
export type Candidates = Page<{ item: VisibleItem; inList: boolean }> & { version: number };
export type MembershipQuery = Search & { subjectIds: string[] };
export type Memberships = Page<{ list: MembershipList; included: string[] }>;

// Callers supply the user's intent. Only this module assigns the idempotency key.
export type Create = {
  name: string;
  mascot: Mascot;
  description?: string;
  pinned?: boolean;
  subjectIds?: string[];
};
export type Patch = {
  expectedVersion: number;
  patch: Partial<Pick<Watchlist, 'name' | 'mascot' | 'description' | 'pinned'>>;
};
export type Delta = { listId: string; expectedVersion: number } & (
  { add: string[]; remove?: string[] } | { add?: string[]; remove: string[] }
);
type Receipt = { requestId: string; replayed: boolean };
export type WriteResult = Receipt & {
  affected: {
    listId: string;
    version: number;
    deleted: boolean;
    added: number;
    removed: number;
    skipped: number;
  }[];
  undoUntil: string | null;
  undoSecondsLeft: number;
};
export type ErrorDetails = {
  subjectIds?: string[];
  listIds?: string[];
  sourceIds?: string[];
  limit?: number;
  kind?: 'lists' | 'members' | 'bytes' | 'batch';
};
export type SaveResult<T> =
  | { state: 'saved'; result: T }
  | { state: 'rejected'; error: ApiError & { details?: ErrorDetails } }
  | {
      state: 'unknown';
      requestId: string;
      check: () => Promise<SaveResult<T>>;
      retry?: () => Promise<SaveResult<T>>;
    };

type FileHeader = { owner: string; exportedAt: string };
export type ArchiveList = Pick<
  Watchlist,
  'id' | 'name' | 'description' | 'mascot' | 'pinned' | 'updatedAt'
> & { createdAt: string; subjectIds: string[] };
export type ArchiveSubject = { id: string; bangumi_id: number; label: string };
export type Archive = FileHeader & {
  format: 'paper-screen-watchlists';
  version: 1;
  data: { subjects: ArchiveSubject[]; watchlists: ArchiveList[] };
};
export type PersonalV2Envelope = FileHeader & {
  format: 'paper-screen-personal';
  version: 2;
  data: Record<string, unknown>;
};
export type PersonalV3 = FileHeader & {
  format: 'paper-screen-personal';
  version: 3;
  data: {
    subjects: {
      id: string;
      bangumi_id: number;
      name: string;
      name_cn: string;
      air_date: string | null;
      nsfw: 0 | 1;
    }[];
    watchlists: ArchiveList[];
    episodes: unknown[];
    notes: unknown[];
    drafts: unknown[];
    revisions: unknown[];
    collections: unknown[];
    progress: unknown[];
    watches: unknown[];
    ratings: unknown[];
    companionBatches?: unknown[];
    companionKeys?: unknown[];
    bangumiPrivateSubjects?: unknown[];
  };
};
type ManifestFile<K> = { kind: K; bytes: number; sha256: string };
export type SplitManifest = FileHeader & {
  files: [ManifestFile<'personal'>, ManifestFile<'watchlists'>];
};
export type SplitExport = {
  format: 'paper-screen-split';
  version: 1;
  omitted: [];
  manifest: SplitManifest;
  personal: PersonalV2Envelope;
  watchlists: Archive;
};
export type PartialExport = {
  format: 'paper-screen-partial';
  version: 1;
  omitted: ['watchlists'];
  personal: PersonalV2Envelope;
};
export type BackupDownload = PersonalV2Envelope | PersonalV3 | SplitExport | PartialExport;
type Side = { name: string; total: number; updatedAt: string };
export type RestoreChoice =
  { sourceId: string; action: 'keep' } | { sourceId: string; action: 'copy'; name: string };
type Approval = { localOnly: true; sync: []; syncCount: 0 } & (
  | { canConfirm: true; expiresAt: string; token: string }
  | { canConfirm: false; expiresAt: null; token: null }
);
export type Plan = Approval & {
  scope: 'watchlists';
  targetUserId: string;
  sourceOwner: string;
  ownerDiffers: boolean;
  create: number;
  unchanged: number;
  members: number;
  conflicts: {
    sourceId: string;
    reason: 'name' | 'id' | 'both';
    current: Side;
    incoming: Side;
    suggestedName: string;
  }[];
  missingSubjects: number;
  missing: { bangumiId: number; name: string; sourceIds: string[] }[];
  skipMissing?: number[];
};
export type PersonalPreviewDelta = Approval &
  ({ scope: 'personal'; watchlists?: never } | { scope: 'all'; watchlists: Plan });
export type PersonalPreview = PersonalPreviewDelta & {
  notes: number;
  inserted: Record<string, number>;
  message: string;
  conflicts: {
    kind: string;
    name: string;
    current: string;
    next: string;
    dailyPending?: boolean;
    dailyPaused?: boolean;
  }[];
};
type LocalRestore = Receipt & { pending: 0; localOnly: true };
export type WatchlistSummary = {
  created: number;
  copied: number;
  kept: number;
  unchanged: number;
  membersAdded: number;
  membersSkipped: number;
  subjectsSkipped: number;
};
export type RestoreResult = LocalRestore & WatchlistSummary & { scope: 'watchlists' };
export type PersonalRestoreResult = LocalRestore & {
  notes: number;
  kept: number;
  replaced: number;
} & ({ scope: 'all'; watchlists: WatchlistSummary } | { scope: 'personal'; watchlists?: never });
export type ReceiptResult = WriteResult | RestoreResult | PersonalRestoreResult;
export type ScopedPart = {
  scope: 'all' | 'personal';
  start: number;
  batches: { note_id: string; images: string }[];
  upload?: string;
};
export type PersonalRestoreV3 = { backup: PersonalV3; upload?: string } & (
  | { dryRun: true; scope: 'personal'; skipMissing?: never }
  | { dryRun: true; scope: 'all'; skipMissing?: number[] }
  | ({ dryRun: false; choices: string; token: string; requestId: string } & (
      | { scope: 'personal'; watchlistChoices?: never; skipMissing?: never }
      | { scope: 'all'; watchlistChoices: RestoreChoice[]; skipMissing?: number[] }
    ))
);
const root = '/api/me/watchlists';
const archivePath = '/api/me/backup/watchlists';
const identifier = /^[A-Za-z0-9_-]{1,200}$/;
function invalid(): never {
  throw new ApiError(400, '请检查片单内容和选择范围。', 'VALIDATION_ERROR');
}
function listPath(id: string) {
  if (!identifier.test(id)) invalid();
  return root + '/' + id;
}
function checkIds(ids: string[], limit: number) {
  if (
    !ids.length ||
    ids.length > limit ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !identifier.test(id))
  )
    invalid();
}
function checkText(input: Patch['patch']) {
  if (
    input.name !== undefined &&
    (!input.name.trim() || [...input.name.trim()].length > 24 || input.name.includes('\0'))
  )
    invalid();
  if (
    input.description !== undefined &&
    ([...input.description].length > 90 || input.description.includes('\0'))
  )
    invalid();
}
function checkCapabilities(c: Capabilities) {
  const limits = {
    maxSubjects: 100,
    maxLists: 20,
    undoSeconds: 3600,
    receiptHours: 168,
    maxListsPerUser: 100,
    maxMembersPerUser: 20000,
    maxArchiveBytes: 16 * 1024 * 1024,
  };
  if (
    c?.contract !== 1 ||
    c.revision !== '1.1.2' ||
    !['enabled', 'readOnly', 'off'].includes(c.mode) ||
    typeof c.canExport !== 'boolean' ||
    c.canRestore !== (c.mode === 'enabled') ||
    (c.mode === 'enabled' && !c.canExport) ||
    (Object.keys(limits) as (keyof typeof limits)[]).some(
      (key) => !Number.isInteger(c[key]) || c[key] < 1 || c[key] > limits[key],
    )
  )
    throw new ApiError(409, '片单服务版本或配置不兼容，请刷新后重试。', 'WL_UNSUPPORTED');
}
const refusals = new Set([
  'VALIDATION_ERROR',
  'AUTH_REQUIRED',
  'EXPECTED_USER_REQUIRED',
  'ACCOUNT_CHANGED',
  'NOT_FOUND',
  'FEATURE_DISABLED',
  'FORBIDDEN',
  'ORIGIN_FORBIDDEN',
  'HOST_FORBIDDEN',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'WL_NAME_EXISTS',
  'WL_STALE',
  'WL_REQUEST_REUSED',
  'WL_UNDO_EXPIRED',
  'WL_PLAN_STALE',
  'WL_TOO_LARGE',
  'WL_SUBJECT_UNAVAILABLE',
  'WL_READ_ONLY',
  'WL_UNSUPPORTED',
  'WL_LIMIT_REACHED',
  'WL_SCOPE_REQUIRED',
  'WL_DAILY_PENDING',
  'WL_UPLOAD_EXPIRED',
]);
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
function rejection(error: ApiError) {
  const raw = error.details;
  const details: ErrorDetails = {};
  if (raw && typeof raw === 'object' && error.code?.startsWith('WL_')) {
    for (const key of ['subjectIds', 'listIds', 'sourceIds'] as const) {
      const ids = (raw as Record<string, unknown>)[key];
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string' && identifier.test(id)))
        details[key] = ids;
    }
    if ('limit' in raw && typeof raw.limit === 'number' && count(raw.limit))
      details.limit = raw.limit;
    if (
      'kind' in raw &&
      (raw.kind === 'lists' ||
        raw.kind === 'members' ||
        raw.kind === 'bytes' ||
        raw.kind === 'batch')
    )
      details.kind = raw.kind;
  }
  return Object.assign(error, { details: Object.keys(details).length ? details : undefined });
}
function validSummary(s: WatchlistSummary) {
  return (
    !!s &&
    [
      s.created,
      s.copied,
      s.kept,
      s.unchanged,
      s.membersAdded,
      s.membersSkipped,
      s.subjectsSkipped,
    ].every(count)
  );
}
function validReceipt(value: ReceiptResult, id: string) {
  if (value?.requestId !== id || typeof value.replayed !== 'boolean') return false;
  if ('scope' in value) {
    if (value.localOnly !== true || value.pending !== 0) return false;
    if (value.scope === 'watchlists') return validSummary(value);
    return (
      [value.notes, value.kept, value.replaced].every(count) &&
      (value.scope === 'all'
        ? validSummary(value.watchlists)
        : value.scope === 'personal' && !('watchlists' in value))
    );
  }
  return (
    Array.isArray(value.affected) &&
    value.affected.length > 0 &&
    value.affected.length <= 20 &&
    value.affected.every(
      (row) =>
        row &&
        identifier.test(row.listId) &&
        count(row.version) &&
        row.version > 0 &&
        typeof row.deleted === 'boolean' &&
        [row.added, row.removed, row.skipped].every(count),
    ) &&
    count(value.undoSecondsLeft) &&
    (value.undoUntil === null
      ? value.undoSecondsLeft === 0
      : Number.isFinite(Date.parse(value.undoUntil)))
  );
}
type Request = <T>(path: string, method?: string, body?: unknown, timeoutMs?: number) => Promise<T>;

// A single explicit intent owns its frozen payload. Never persist it or repeat a
// mutation automatically. A late lookup and a retry share one in-flight promise.
function submit<T extends ReceiptResult>(
  request: Request,
  signal: AbortSignal,
  path: string,
  method: string,
  input: object,
  expiresAt: number,
): Promise<SaveResult<T>> {
  // UUIDv7 retains 74 random bits and identifies stale requests even after
  // their receipts have been purged. The timestamp never grants access.
  const stamp = Date.now().toString(16).padStart(12, '0');
  const requestId = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7' + crypto.randomUUID().slice(15);
  const body = structuredClone({ ...input, requestId });
  const restore = 'scope' in input ? input.scope : undefined;
  let deadline = Math.min(expiresAt, Date.now() + 5 * 60_000);
  let retried = false;
  let current: Promise<SaveResult<T>> | undefined;
  let final: SaveResult<T> | undefined;
  function unresolved(): SaveResult<T> {
    return {
      state: 'unknown',
      requestId,
      check: () => run(false),
      ...(!retried && Date.now() < deadline ? { retry: () => run(true) } : {}),
    };
  }
  async function execute(write: boolean): Promise<SaveResult<T>> {
    try {
      const response = write
        ? await request<T>(path, method, body, restore ? UPLOAD_TIMEOUT_MS : 20_000)
        : await request<T>(root + '/receipts', 'POST', { requestId }, 20_000);
      if (
        validReceipt(response, requestId) &&
        (write || response.replayed) &&
        (restore ? 'scope' in response && response.scope === restore : !('scope' in response))
      ) {
        final = { state: 'saved', result: response };
        return final;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ApiError) {
        // An expired write can have a missing receipt even after a successful commit.
        if (write && error.code === 'WL_RECEIPT_UNKNOWN') deadline = 0;
        if (['AUTH_REQUIRED', 'ACCOUNT_CHANGED', 'FORBIDDEN'].includes(error.code ?? '')) {
          deadline = 0;
          if (!write || retried) throw error;
        }
        if (
          write &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          refusals.has(error.code ?? '')
        ) {
          // A late refusal cannot disprove that an earlier attempt committed.
          if (!retried) {
            final = { state: 'rejected', error: rejection(error) };
            return final;
          }
        }
      }
    }
    return write ? execute(false) : unresolved();
  }
  function run(retry: boolean): Promise<SaveResult<T>> {
    signal.throwIfAborted();
    if (final) return Promise.resolve(final);
    if (current) return current;
    if (retry && (retried || Date.now() >= deadline)) return Promise.resolve(unresolved());
    if (retry) retried = true;
    current = execute(retry).finally(() => {
      current = undefined;
    });
    return current;
  }
  return execute(true);
}

/** Follow the account's signal plus one read's own signal. */
function follow(signals: AbortSignal[]) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  for (const s of signals) {
    if (s.aborted) stop();
    else s.addEventListener('abort', stop, { once: true });
  }
  return {
    signal: controller.signal,
    release: () => signals.forEach((s) => s.removeEventListener('abort', stop)),
  };
}

/** Bind one client to one account generation. Abort its signal on logout or a scope change. */
export async function watchlistsApi(scope: AccountScope, signal: AbortSignal) {
  const { accountId } = scope;
  if (scope.enabled === false || (!accountId && (accountId !== null || scope.enabled !== true)))
    throw new ApiError(401, '请先登录。', 'AUTH_REQUIRED');
  const request: Request = async <T>(
    path: string,
    method = 'GET',
    body?: unknown,
    timeoutMs?: number,
  ) => {
    signal.throwIfAborted();
    try {
      return await api<T>(path, { accountId, signal, method, body, timeoutMs });
    } finally {
      signal.throwIfAborted();
    }
  };
  const caps = await request<Capabilities>(root + '/capabilities');
  checkCapabilities(caps);
  Object.freeze(caps);
  // Only reads take a caller's signal. Cancelling a write would leave its outcome unknown.
  const read = async <T>(path: string, body?: object, stale?: AbortSignal) => {
    if (caps.mode === 'off') throw new ApiError(403, '片单暂时不可用。', 'FEATURE_DISABLED');
    const method = body ? 'POST' : 'GET';
    if (!stale) return request<T>(path, method, body);
    signal.throwIfAborted();
    stale.throwIfAborted();
    const both = follow([signal, stale]);
    try {
      return await api<T>(path, { accountId, signal: both.signal, method, body });
    } finally {
      both.release();
      signal.throwIfAborted();
      stale.throwIfAborted();
    }
  };
  const write = (path: string, method: string, body: object) => {
    if (caps.mode !== 'enabled') throw new ApiError(409, '片单暂时不可修改。', 'WL_READ_ONLY');
    return submit<WriteResult>(request, signal, path, method, body, Infinity);
  };
  return {
    capabilities: caps,
    query: (params: Query = {}, stale?: AbortSignal) => read<Lists>(root + '/query', params, stale),
    detail: (id: string) => read<Watchlist>(listPath(id)),
    items: (id: string, params: ItemsQuery = {}, stale?: AbortSignal) =>
      read<Results>(listPath(id) + '/items', params, stale),
    pick: (id: string, params: PickQuery = {}) => {
      const { q, status, category, year, episodes, tags } = params;
      return read<PickResult>(listPath(id) + '/pick', {
        q,
        status,
        category,
        year,
        episodes,
        tags,
      });
    },
    candidates: (id: string, params: CandidatesQuery = {}, stale?: AbortSignal) =>
      read<Candidates>(listPath(id) + '/candidates', params, stale),
    memberships: (params: MembershipQuery, stale?: AbortSignal) => {
      checkIds(params.subjectIds, caps.maxSubjects);
      return read<Memberships>(root + '/memberships', params, stale);
    },
    create: (input: Create) => {
      checkText(input);
      if (input.subjectIds?.length) checkIds(input.subjectIds, caps.maxSubjects);
      return write(root, 'POST', input);
    },
    edit: (id: string, input: Patch) => {
      if (!Object.keys(input.patch).length) invalid();
      checkText(input.patch);
      return write(listPath(id), 'PATCH', input);
    },
    delete: (id: string, expectedVersion: number) =>
      write(listPath(id), 'DELETE', { expectedVersion }),
    changes: (changes: Delta[]) => {
      checkIds(
        changes.map((d) => d.listId),
        caps.maxLists,
      );
      const subjects = new Set<string>();
      for (const { add, remove } of changes) {
        const ids = [...(add ?? []), ...(remove ?? [])];
        if (add?.length === 0 || remove?.length === 0) invalid();
        checkIds(ids, caps.maxSubjects);
        for (const id of ids) subjects.add(id);
      }
      if (subjects.size > caps.maxSubjects) invalid();
      return write(root + '/changes', 'POST', { changes });
    },
    undo: (originalRequestId: string) => write(root + '/undo', 'POST', { originalRequestId }),
    async receipt(requestId: string) {
      const value = await request<ReceiptResult>(root + '/receipts', 'POST', { requestId }, 20_000);
      if (!validReceipt(value, requestId) || !value.replayed)
        throw new ApiError(502, '无法核实保存结果。', 'BAD_RESPONSE');
      return value;
    },
    async exportPersonal() {
      const value = await request<BackupDownload>(
        '/api/me/backup?split=1',
        'GET',
        undefined,
        UPLOAD_TIMEOUT_MS,
      );
      const owner = accountId ?? 'local-user';
      if (value?.format === 'paper-screen-split') {
        const files = await verifySplit(value, owner);
        return { format: value.format, files } as const;
      }
      const partial = value?.format === 'paper-screen-partial';
      if (
        partial &&
        (value.version !== 1 ||
          value.omitted?.length !== 1 ||
          value.omitted[0] !== 'watchlists' ||
          value.personal?.version !== 2)
      )
        invalid();
      const file = partial ? value.personal : value;
      if (
        file?.format !== 'paper-screen-personal' ||
        file.owner !== owner ||
        ![2, 3].includes(file.version) ||
        !file.data ||
        ![
          'subjects',
          'episodes',
          'notes',
          'drafts',
          'revisions',
          'collections',
          'progress',
          'watches',
          'ratings',
        ].every((k) => Array.isArray((file.data as Record<string, unknown>)[k]))
      )
        invalid();
      if (file.version === 3) extractWatchlists(file);
      else if ('watchlists' in file.data) invalid();
      return { format: value.format, file } as const;
    },
    async previewPersonal(input: PersonalV3, range: 'all' | 'personal', skipMissing?: number[]) {
      if (range !== 'all' && range !== 'personal') invalid();
      if (range === 'all' && !caps.canRestore)
        throw new ApiError(409, '暂时无法恢复片单。', 'WL_READ_ONLY');
      if (
        skipMissing &&
        (range !== 'all' ||
          !skipMissing.length ||
          skipMissing.some(
            (n, i) => !Number.isSafeInteger(n) || n < 1 || (i > 0 && n <= skipMissing[i - 1]),
          ))
      )
        invalid();
      const skipped = skipMissing?.slice();
      const file = structuredClone(input);
      extractWatchlists(file);
      const prepared = prepareRestoreFile(file, new Blob([JSON.stringify(file)]).size);
      let upload: string | undefined,
        start = 0;
      const cancel = async () => {
        if (upload && !signal.aborted)
          await request('/api/me/backup/parts', 'POST', {
            scope: range,
            upload,
            cancel: true,
          }).catch(() => {});
      };
      try {
        for (const batches of prepared.groups) {
          const part: ScopedPart = { scope: range, start, batches, upload };
          const reply = await request<{ upload: string; next: number }>(
            '/api/me/backup/parts',
            'POST',
            part,
            UPLOAD_TIMEOUT_MS,
          );
          if (
            !reply?.upload ||
            !identifier.test(reply.upload) ||
            (upload && reply.upload !== upload) ||
            reply.next !== start + batches.length
          )
            invalid();
          upload = reply.upload;
          start = reply.next;
        }
        const base = { scope: range, backup: prepared.backup, upload, skipMissing: skipped };
        const path = '/api/me/backup/restore';
        const plan = await request<PersonalPreview>(
          path,
          'POST',
          { ...base, dryRun: true },
          UPLOAD_TIMEOUT_MS,
        );
        if (
          plan?.scope !== range ||
          !Array.isArray(plan.conflicts) ||
          !count(plan.notes) ||
          plan.localOnly !== true ||
          plan.syncCount !== 0 ||
          !Array.isArray(plan.sync) ||
          plan.sync.length
        )
          invalid();
        const inner = plan.watchlists;
        if (
          range === 'all' &&
          (!inner ||
            inner.scope !== 'watchlists' ||
            inner.sourceOwner !== file.owner ||
            inner.targetUserId !== (accountId ?? 'local-user') ||
            inner.ownerDiffers !== (inner.targetUserId !== file.owner))
        )
          invalid();
        if (plan.canConfirm) assertRestorable(plan, skipped);
        else if (
          plan.canConfirm !== false ||
          !inner ||
          skipped ||
          !inner.missing?.length ||
          inner.missingSubjects !== inner.missing.length ||
          inner.localOnly !== true ||
          inner.syncCount !== 0 ||
          !Array.isArray(inner.sync) ||
          inner.sync.length ||
          inner.canConfirm !== false ||
          inner.token !== null ||
          inner.expiresAt !== null ||
          plan.token !== null ||
          plan.expiresAt !== null
        )
          invalid();
        const proof = structuredClone(plan);
        let closed = false;
        return {
          plan,
          async cancel() {
            if (!closed) {
              closed = true;
              await cancel();
            }
          },
          confirm(choices: string, watchlistChoices?: RestoreChoice[]) {
            if (closed) invalid();
            assertRestorable(proof, skipped);
            if (
              typeof choices !== 'string' ||
              choices.length !== proof.conflicts.length ||
              /[^01]/.test(choices) ||
              proof.conflicts.some((c, i) => c.dailyPending && choices[i] === '1')
            )
              invalid();
            if (proof.scope === 'all') {
              const ids = new Set(watchlistChoices?.map((c) => c.sourceId));
              if (
                !watchlistChoices ||
                ids.size !== watchlistChoices.length ||
                ids.size !== proof.watchlists.conflicts.length ||
                proof.watchlists.conflicts.some((c) => !ids.has(c.sourceId))
              )
                invalid();
            } else if (watchlistChoices !== undefined) invalid();
            closed = true;
            return submit<PersonalRestoreResult>(
              request,
              signal,
              path,
              'POST',
              { ...base, dryRun: false, choices, watchlistChoices, token: proof.token },
              Date.parse(proof.expiresAt),
            ).then(async (result) => {
              // Unknown outcomes still need these parts for a same-ID retry.
              if (result.state === 'rejected') await cancel();
              return result;
            });
          },
        };
      } catch (error) {
        await cancel();
        throw error;
      }
    },
    async exportLists() {
      if (!caps.canExport) throw new ApiError(403, '暂时无法导出片单。', 'FEATURE_DISABLED');
      const value = await request<Archive>(archivePath, 'GET', undefined, UPLOAD_TIMEOUT_MS);
      validateArchive(value);
      if (value.owner !== (accountId ?? 'local-user'))
        throw new ApiError(409, '账号已切换。', 'ACCOUNT_CHANGED');
      return value;
    },
    async preview(archive: Archive, skipMissing?: number[]) {
      if (!caps.canRestore) throw new ApiError(409, '暂时无法恢复片单。', 'WL_READ_ONLY');
      validateArchive(archive);
      const backup = structuredClone(archive);
      const skipped = skipMissing?.slice();
      if (
        skipped &&
        (!skipped.length ||
          skipped.some(
            (n, i) => !Number.isSafeInteger(n) || n < 1 || (i > 0 && n <= skipped[i - 1]),
          ))
      )
        invalid();
      const base = { scope: 'watchlists', backup, skipMissing: skipped };
      const plan = await request<Plan>(
        archivePath + '/preview',
        'POST',
        { ...base, dryRun: true },
        UPLOAD_TIMEOUT_MS,
      );
      if (
        plan.scope !== 'watchlists' ||
        plan.targetUserId !== (accountId ?? 'local-user') ||
        plan.sourceOwner !== backup.owner ||
        plan.ownerDiffers !== (plan.targetUserId !== plan.sourceOwner) ||
        plan.localOnly !== true ||
        plan.syncCount !== 0 ||
        !Array.isArray(plan.sync) ||
        plan.sync.length
      )
        throw new ApiError(409, '恢复范围或账号不一致，请重新预检。', 'WL_PLAN_STALE');
      // Keep the proof independent of any mutable view state.
      const proof = structuredClone(plan);
      let submitted = false;
      return {
        plan,
        confirm(choices: RestoreChoice[]) {
          if (submitted) throw new ApiError(409, '本次预检已提交，请核对结果。', 'WL_PLAN_STALE');
          assertRestorable(proof, skipped);
          const ids = new Set(choices.map((c) => c.sourceId));
          if (
            ids.size !== choices.length ||
            ids.size !== proof.conflicts.length ||
            proof.conflicts.some((c) => !ids.has(c.sourceId))
          )
            invalid();
          submitted = true;
          return submit<RestoreResult>(
            request,
            signal,
            archivePath + '/confirm',
            'POST',
            { ...base, dryRun: false, token: proof.token, choices },
            Date.parse(proof.expiresAt),
          );
        },
      };
    },
  };
}
export type WatchlistsClient = Awaited<ReturnType<typeof watchlistsApi>>;
