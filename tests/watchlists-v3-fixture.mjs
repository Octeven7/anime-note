import { randomUUIDv7 } from 'node:crypto';
import { openDatabase, migrateWatchlists } from '../server/database.mjs';
import { storeBundle } from '../server/catalog.mjs';
import {
  createNote,
  LOCAL_USER_ID as userId,
  setCollection,
  setEpisode,
} from '../server/personal.mjs';
import { watchlistService, watchlistRoute } from '../server/watchlists.mjs';
import { createApp } from '../server/app.mjs';
import { listenLoopback } from './loopback.mjs';

// Only synthetic data. Start a new pair for each scenario.
export function v3Fixture(scenario = 'normal') {
  const db = openDatabase(':memory:');
  const source = openDatabase(':memory:');
  let clock = Date.now();
  const options = {
    mode: scenario === 'off' ? 'off' : 'enabled',
    policy: { perMinute: 200, globalPerMinute: 1000, maxBytes: 128 * 1024 * 1024 },
    now: () => clock,
  };
  function seed(target, enabled) {
    migrateWatchlists(target);
    const sid = (n) =>
      storeBundle(target, {
        subject: { id: n, type: 2, name: '合成动画 ' + n },
        episodes: [{ id: n + 1000, sort: 1, type: 1 }],
        characters: [],
        persons: [],
      });
    const a = sid(301),
      b = target === db && scenario === 'missing' ? null : sid(303);
    const service = watchlistService(target, {
      ...options,
      mode: enabled ? 'enabled' : options.mode,
    });
    function add(name, subjectIds = []) {
      return service.handle({ userId }, watchlistRoute('POST', '/api/me/watchlists'), {
        requestId: randomUUIDv7(),
        name,
        mascot: 'matcha',
        subjectIds,
      });
    }
    if (target === source) {
      setCollection(target, userId, a, { status: 'wish' });
      createNote(target, userId, { subjectId: a, scope: 'overall', body: '合成笔记' });
      add('待看', [b, a]);
      add('空片单');
    } else if (scenario === 'conflict') add('待看');
    else if (scenario === 'capacity') for (let i = 0; i < 99; i++) add('现有 ' + i);
    else if (['paused', 'pending'].includes(scenario)) {
      setCollection(target, userId, a, { status: 'doing' });
      setEpisode(target, userId, a, 'bgm-episode-1301', { watched: true });
      target
        .prepare(
          "INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at,sync_watched) VALUES(?,42,'fixture','disabled',0,1)",
        )
        .run(userId);
      target
        .prepare(
          "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,'bgm-episode-1301','fixture',?)",
        )
        .run(userId, scenario === 'paused' ? null : clock + 600000);
    }
    return service;
  }
  const from = seed(source, true);
  const backup = from.handle({ userId }, { op: 'download', split: true });
  const archive = from.handle({ userId }, watchlistRoute('GET', '/api/me/backup/watchlists'));
  source.close();
  const service = seed(db, false);
  return {
    db,
    options,
    backup,
    archive,
    service,
    tick(ms) {
      clock += ms;
    },
    close() {
      db.close();
    },
  };
}
export function serveV3(fixture) {
  return listenLoopback((port) =>
    createApp({
      port,
      db: fixture.db,
      client: {},
      releaseNotes: [],
      watchlistOptions: fixture.options,
    }),
  );
}
if (import.meta.main) {
  const fixture = v3Fixture(process.argv[2]);
  fixture.options.now = Date.now;
  const server = await serveV3(fixture);
  console.log(JSON.stringify(fixture.backup));
  console.error('Temporary local API http://127.0.0.1:' + server.address().port);
}
