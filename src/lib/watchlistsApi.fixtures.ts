// Synthetic examples for component tests. No account or UI imports.
import type { Archive, Capabilities, Lists, Plan, Results, WriteResult } from './watchlistsApi';

export const capabilities: Capabilities = {
  contract: 1,
  revision: '1.1.2',
  mode: 'enabled',
  canExport: true,
  canRestore: true,
  maxSubjects: 100,
  maxLists: 20,
  maxListsPerUser: 100,
  maxMembersPerUser: 20000,
  maxArchiveBytes: 16777216,
  undoSeconds: 10,
  receiptHours: 24,
};
const cover = {
  id: 'demo_303',
  bangumi_id: 303,
  name: 'Sample',
  name_cn: '雨天散步',
  restricted: false,
  image_url: null,
} as const;
const list = {
  id: 'demo_list',
  name: '周末短篇',
  description: '',
  mascot: 'soda',
  pinned: false,
  version: 2,
  updatedAt: '2026-12-24T09:00:00Z',
  total: 2,
  wish: 0,
  done: 0,
  covers: [cover],
} as const;
export const overview: Lists = {
  page: 1,
  limit: 24,
  total: 1,
  items: [{ ...list, covers: [cover] }],
};
export const results: Results = {
  page: 1,
  limit: 24,
  total: 2,
  list: overview.items[0],
  statusCounts: { wish: 0, doing: 0, done: 0, hold: 0, dropped: 0, unmarked: 2 },
  facets: { categories: ['TV'], years: [], tags: [{ tag: '日常', count: 1 }] },
  items: [
    {
      ...cover,
      air_date: null,
      platform: 'TV',
      score: null,
      status: 'unmarked',
      totalEpisodes: 12,
      tags: ['日常'],
    },
    { id: 'demo_hidden', restricted: true },
  ],
};
export const archive: Archive = {
  format: 'paper-screen-watchlists',
  version: 1,
  owner: 'demo_user',
  exportedAt: list.updatedAt,
  data: {
    subjects: [{ id: 's1', bangumi_id: 303, label: '雨天散步' }],
    watchlists: [
      {
        id: 'demo_import',
        name: '雨天',
        mascot: 'matcha',
        pinned: false,
        description: '',
        createdAt: list.updatedAt,
        updatedAt: list.updatedAt,
        subjectIds: ['s1'],
      },
    ],
  },
};
export function preview(): Plan {
  return {
    scope: 'watchlists',
    targetUserId: archive.owner,
    sourceOwner: archive.owner,
    ownerDiffers: false,
    localOnly: true,
    syncCount: 0,
    sync: [],
    token: 'test-plan',
    expiresAt: new Date(Date.now() + 900000).toISOString(),
    canConfirm: true,
    create: 1,
    unchanged: 0,
    conflicts: [],
    members: 1,
    missingSubjects: 0,
    missing: [],
  };
}
export function saved(requestId: string, replayed = false): WriteResult {
  return {
    requestId,
    replayed,
    affected: [{ listId: list.id, version: 3, added: 1, removed: 0, skipped: 0, deleted: false }],
    undoUntil: null,
    undoSecondsLeft: 0,
  };
}
