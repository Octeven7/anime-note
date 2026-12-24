import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase, restoreSnapshot, EXIT_CODES } from './db-backup.mjs';
import { openDatabase } from './database.mjs';
import { upsertSubject } from './catalog.mjs';
import { addRating, createNote, publishNote, setCollection, setEpisode } from './personal.mjs';

const A = 'user_alpha';
const B = 'user_beta';
const CLI = fileURLToPath(new URL('./db-backup-cli.mjs', import.meta.url));
const SECRET_NOTE = 'TOPSECRET-ALPHA-NOTE-BODY';
const SECRET_TOKEN = 'a'.repeat(64);
const SECRET_INVITE = 'c'.repeat(64);

function iso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function insertEpisode(db, { id, subjectId, bangumiId, sort = 1, name = '第1话' }) {
  db.prepare(
    `INSERT INTO episodes(id,subject_id,bangumi_id,sort,type,name,name_cn,air_date,payload)
     VALUES(?,?,?,?,0,?,?,?,?)`,
  ).run(
    id,
    subjectId,
    bangumiId,
    sort,
    name,
    name,
    '2024-01-01',
    JSON.stringify({ id: bangumiId, sort, type: 0, name, name_cn: name, airdate: '2024-01-01' }),
  );
}

function publishPrivateNote(db, userId, input) {
  const note = createNote(db, userId, { ...input, isPublic: false });
  publishNote(db, userId, note.id, { expectedVersion: note.version });
  return {
    noteId: note.id,
    revisionId: db.prepare('SELECT published_revision_id FROM notes WHERE id=?').get(note.id)
      .published_revision_id,
  };
}

function seedDatabase(filename) {
  const db = openDatabase(filename);
  const created = iso();
  const expires = iso(7 * 24 * 60 * 60 * 1000);

  for (const [id, displayName] of [
    [A, 'Alpha'],
    [B, 'Beta'],
  ]) {
    db.prepare("INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'member')").run(
      id,
      displayName,
      created,
    );
    db.prepare(
      `INSERT INTO account_credentials
       (user_id,username,password_hash,password_salt,kdf_version,kdf_n,kdf_r,kdf_p,created_at)
       VALUES(?,?,?,?,1,131072,8,1,?)`,
    ).run(
      id,
      displayName.toLowerCase(),
      (id === A ? '1' : '2').repeat(64),
      'x'.repeat(32),
      created,
    );
    db.prepare(
      `INSERT INTO auth_sessions(id,user_id,token_hash,created_at,expires_at,revoked_at)
       VALUES(?,?,?,?,?,NULL)`,
    ).run(`sess_${id}`, id, id === A ? SECRET_TOKEN : 'b'.repeat(64), created, expires);
    db.prepare(
      `INSERT INTO account_preferences(user_id,default_visibility,allow_followers,public_profile,share_ratings)
       VALUES(?,'private',1,0,0)`,
    ).run(id);
  }

  db.prepare(
    `INSERT INTO invite_codes(id,code_hash,created_at,expires_at,used_at,used_by,revoked_at)
     VALUES('invite_beta',?,?,?,?,?,NULL)`,
  ).run(SECRET_INVITE, created, expires, created, B);
  db.prepare('INSERT INTO user_follows(follower_id,followed_id) VALUES(?,?)').run(A, B);

  const alphaSubjectId = upsertSubject(db, {
    id: 101,
    type: 2,
    name: 'Alpha Anime',
    name_cn: '甲番',
    date: '2024-01-01',
    summary: 'alpha subject',
    rating: { score: 8.1, total: 1000, rank: 12 },
    tags: ['alpha'],
  });
  const betaSubjectId = upsertSubject(db, {
    id: 202,
    type: 2,
    name: 'Beta Anime',
    name_cn: '乙番',
    date: '2024-04-01',
    summary: 'beta subject',
    rating: { score: 7.7, total: 800, rank: 30 },
    tags: ['beta'],
  });
  const alphaEpisodeId = 'bgm-episode-101';
  insertEpisode(db, {
    id: alphaEpisodeId,
    subjectId: alphaSubjectId,
    bangumiId: 101,
  });

  const alphaOverall = publishPrivateNote(db, A, {
    subjectId: alphaSubjectId,
    scope: 'overall',
    title: 'Alpha overall',
    body: SECRET_NOTE,
  });
  const alphaEpisode = publishPrivateNote(db, A, {
    subjectId: alphaSubjectId,
    episodeId: alphaEpisodeId,
    scope: 'episode',
    title: 'Alpha episode',
    body: 'alpha episode body',
    feeling: 'good',
    scenes: [{ time: '01:00', text: 'alpha scene' }],
  });
  const betaOverall = publishPrivateNote(db, B, {
    subjectId: betaSubjectId,
    scope: 'overall',
    title: 'Beta overall',
    body: 'beta overall body',
  });

  setCollection(db, A, alphaSubjectId, { status: 'doing' });
  setEpisode(db, A, alphaSubjectId, alphaEpisodeId, { watched: true });
  addRating(db, A, alphaSubjectId, { score: 9 });
  setCollection(db, B, betaSubjectId, { status: 'wish' });
  addRating(db, B, betaSubjectId, { score: 7 });

  db.prepare(
    'INSERT INTO idempotency_keys(user_id,key,request_hash,resource_id) VALUES(?,?,?,?)',
  ).run(A, 'alpha-key', 'hash-alpha', alphaOverall.noteId);
  db.prepare('INSERT INTO impression_likes(revision_id,user_id,created_at) VALUES(?,?,?)').run(
    alphaOverall.revisionId,
    B,
    created,
  );
  const replyId = 'reply_beta';
  db.prepare(
    'INSERT INTO impression_replies(id,revision_id,user_id,body,created_at) VALUES(?,?,?,?,?)',
  ).run(replyId, alphaOverall.revisionId, B, 'beta reply body', created);
  db.prepare(
    `INSERT INTO community_notifications(id,recipient_id,actor_id,revision_id,reply_id,kind,created_at,read_at)
     VALUES('notif_alpha',?,?,?,?,'reply',?,NULL)`,
  ).run(A, B, alphaOverall.revisionId, replyId, created);
  for (let index = 0; index < 20; index++)
    db.prepare('INSERT INTO calendar_cache(key,payload,fetched_at) VALUES(?,?,?)').run(
      `calendar-${index}`,
      '{}',
      created,
    );

  return {
    db,
    alphaSubjectId,
    betaSubjectId,
    alphaEpisodeId,
    alphaOverall,
    alphaEpisode,
    betaOverall,
    replyId,
  };
}

async function withTempDir(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'paper-screen-db-backup-'));
  try {
    return await fn(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function noTemporaryArtifacts(entries) {
  return entries.filter((name) => name.includes('.paper-screen-'));
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('整库备份可恢复，两个账号的数据与关联完整', async () => {
  await withTempDir(async (directory) => {
    const live = join(directory, 'live.sqlite');
    const snapshot = join(directory, 'backup.sqlite');
    const restored = join(directory, 'drill.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();

    const backup = await backupDatabase({ source: live, output: snapshot });
    assert.equal(backup.schemaVersion, 36);
    assert.ok(backup.pages > 0);
    assert.ok(backup.size > 0);
    if (process.platform !== 'win32') assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);

    const drill = await restoreSnapshot({
      snapshot,
      target: restored,
      protectedPath: live,
    });
    assert.equal(drill.schemaVersion, 36);
    assert.ok(drill.size > 0);
    if (process.platform !== 'win32') assert.equal((await stat(restored)).mode & 0o777, 0o600);
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);

    const db = new DatabaseSync(restored, { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(
        db.prepare('SELECT username FROM account_credentials WHERE user_id=?').get(A).username,
        'alpha',
      );
      assert.equal(
        db.prepare('SELECT username FROM account_credentials WHERE user_id=?').get(B).username,
        'beta',
      );
      assert.equal(
        db.prepare('SELECT token_hash FROM auth_sessions WHERE user_id=?').get(A).token_hash,
        SECRET_TOKEN,
      );
      assert.equal(
        db.prepare('SELECT used_by FROM invite_codes WHERE id=?').get('invite_beta').used_by,
        B,
      );
      assert.equal(
        db.prepare('SELECT followed_id FROM user_follows WHERE follower_id=?').get(A).followed_id,
        B,
      );
      assert.equal(
        db
          .prepare('SELECT user_id FROM impression_likes WHERE revision_id=?')
          .get(seed.alphaOverall.revisionId).user_id,
        B,
      );
      assert.equal(
        db.prepare('SELECT body FROM impression_replies WHERE id=?').get(seed.replyId).body,
        'beta reply body',
      );
      assert.equal(
        db.prepare('SELECT recipient_id FROM community_notifications WHERE id=?').get('notif_alpha')
          .recipient_id,
        A,
      );
      assert.equal(
        db
          .prepare('SELECT resource_id FROM idempotency_keys WHERE user_id=? AND key=?')
          .get(A, 'alpha-key').resource_id,
        seed.alphaOverall.noteId,
      );

      for (const [userId, subjectId] of [
        [A, seed.alphaSubjectId],
        [B, seed.betaSubjectId],
      ]) {
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM notes WHERE user_id=?').get(userId).n,
          userId === A ? 2 : 1,
        );
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM collections WHERE user_id=?').get(userId).n,
          1,
        );
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM overall_ratings WHERE user_id=?').get(userId).n,
          1,
        );
        assert.ok(
          db
            .prepare('SELECT 1 FROM collections WHERE user_id=? AND subject_id=?')
            .get(userId, subjectId),
        );
      }
      assert.equal(
        db
          .prepare('SELECT count(*) AS n FROM episode_progress WHERE user_id=? AND watched=1')
          .get(A).n,
        1,
      );
      assert.ok(
        db
          .prepare('SELECT 1 FROM watch_events WHERE user_id=? AND episode_id=?')
          .get(A, seed.alphaEpisodeId),
      );
      const alphaNote = db
        .prepare(
          `SELECT d.body AS draft_body,r.body AS revision_body
           FROM notes n JOIN note_drafts d ON d.note_id=n.id
           JOIN note_revisions r ON r.id=n.published_revision_id
           WHERE n.id=?`,
        )
        .get(seed.alphaOverall.noteId);
      assert.equal(alphaNote.draft_body, SECRET_NOTE);
      assert.equal(alphaNote.revision_body, SECRET_NOTE);
      assert.equal(
        db.prepare('SELECT body FROM note_drafts WHERE note_id=?').get(seed.betaOverall.noteId)
          .body,
        'beta overall body',
      );
    } finally {
      db.close();
    }
  });
});

test('运行中的 WAL 写入可被一致性快照捕获', async () => {
  await withTempDir(async (directory) => {
    const live = join(directory, 'live.sqlite');
    const snapshot = join(directory, 'backup.sqlite');
    const seed = seedDatabase(live);
    const writer = new DatabaseSync(live);
    writer.exec('PRAGMA busy_timeout=5000');
    const before = writer.prepare('SELECT count(*) AS n FROM calendar_cache').get().n;
    writer
      .prepare('INSERT INTO calendar_cache(key,payload,fetched_at) VALUES(?,?,?)')
      .run('wal-committed-before', '{}', iso());
    assert.ok(existsSync(live + '-wal'));

    let writes = 0;
    const timer = setInterval(() => {
      if (writes >= 40) return;
      try {
        writer
          .prepare('INSERT INTO calendar_cache(key,payload,fetched_at) VALUES(?,?,?)')
          .run(`wal-live-${writes}`, '{}', iso());
        writes++;
      } catch {
        // A concurrent checkpoint can briefly hold a lock; the snapshot is
        // still accepted by its own integrity checks.
      }
    }, 2);
    let result;
    try {
      result = await backupDatabase({ source: live, output: snapshot });
    } finally {
      clearInterval(timer);
    }
    const after = writer.prepare('SELECT count(*) AS n FROM calendar_cache').get().n;
    writer.close();
    seed.db.close();

    assert.equal(result.schemaVersion, 36);
    const restored = new DatabaseSync(snapshot, { readOnly: true });
    try {
      const snapshotCount = restored.prepare('SELECT count(*) AS n FROM calendar_cache').get().n;
      assert.ok(snapshotCount >= before + 1, 'must include the committed WAL frame');
      assert.ok(snapshotCount <= after, 'snapshot cannot contain future rows');
      assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      restored.close();
    }
  });
});

test('源库损坏、路径缺失与热 WAL 快照有明确退出码', async () => {
  await withTempDir(async (directory) => {
    const corrupt = join(directory, 'corrupt.sqlite');
    const output = join(directory, 'backup.sqlite');
    await writeFile(corrupt, 'not a sqlite database');
    await assert.rejects(
      backupDatabase({ source: corrupt, output }),
      (error) => error.exitCode === EXIT_CODES.SOURCE_INVALID,
    );
    assert.equal(existsSync(output), false);
    await assert.rejects(
      backupDatabase({ source: join(directory, 'missing.sqlite'), output }),
      (error) => error.exitCode === EXIT_CODES.SOURCE_MISSING,
    );
    await assert.rejects(
      restoreSnapshot({
        snapshot: join(directory, 'missing.sqlite'),
        target: join(directory, 'drill.sqlite'),
        protectedPath: join(directory, 'live.sqlite'),
      }),
      (error) => error.exitCode === EXIT_CODES.SOURCE_MISSING,
    );

    const live = join(directory, 'live.sqlite');
    const snapshot = join(directory, 'valid.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();
    await backupDatabase({ source: live, output: snapshot });
    const hot = join(directory, 'hot.sqlite');
    await copyFile(snapshot, hot);
    await writeFile(hot + '-wal', 'unmerged wal');
    await assert.rejects(
      restoreSnapshot({
        snapshot: hot,
        target: join(directory, 'drill.sqlite'),
        protectedPath: live,
      }),
      (error) => error.exitCode === EXIT_CODES.VERIFY,
    );
    assert.equal(existsSync(join(directory, 'drill.sqlite')), false);
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);
  });
});

test('损坏或不完整快照被拒绝，目标与临时文件不会残留', async () => {
  await withTempDir(async (directory) => {
    const corrupt = join(directory, 'corrupt.sqlite');
    const target = join(directory, 'drill.sqlite');
    await writeFile(corrupt, Buffer.from('this is not a sqlite database'));

    await assert.rejects(
      restoreSnapshot({ snapshot: corrupt, target, protectedPath: join(directory, 'live.sqlite') }),
      (error) => error.exitCode === EXIT_CODES.VERIFY,
    );
    assert.equal(existsSync(target), false);
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);

    const live = join(directory, 'live.sqlite');
    const valid = join(directory, 'valid.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();
    await backupDatabase({ source: live, output: valid });
    const fkBroken = join(directory, 'fk-broken.sqlite');
    await copyFile(valid, fkBroken);
    const broken = new DatabaseSync(fkBroken);
    broken.exec('PRAGMA foreign_keys=OFF');
    broken
      .prepare(
        `INSERT INTO notes(id,user_id,subject_id,episode_id,scope,created_at,deleted_at,version,updated_at,published_revision_id)
         VALUES('note_orphan','ghost_user',?,NULL,'overall',?,NULL,0,?,NULL)`,
      )
      .run(seed.alphaSubjectId, iso(), iso());
    broken.close();
    await assert.rejects(
      restoreSnapshot({ snapshot: fkBroken, target, protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.VERIFY,
    );
    assert.equal(existsSync(target), false);
  });
});

test('同路径与已存在目标均被拒绝，失败后可安全重试', async () => {
  await withTempDir(async (directory) => {
    const live = join(directory, 'live.sqlite');
    const snapshot = join(directory, 'backup.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();

    await assert.rejects(
      backupDatabase({ source: live, output: live }),
      (error) => error.exitCode === EXIT_CODES.DESTINATION,
    );
    await assert.rejects(
      backupDatabase({ source: live, output: live + '-wal' }),
      (error) => error.exitCode === EXIT_CODES.DESTINATION,
    );

    const existing = join(directory, 'existing.sqlite');
    await writeFile(existing, 'do not replace');
    await assert.rejects(
      backupDatabase({ source: live, output: existing }),
      (error) => error.exitCode === EXIT_CODES.DESTINATION,
    );
    assert.equal(await readFile(existing, 'utf8'), 'do not replace');

    await backupDatabase({ source: live, output: snapshot });
    const target = join(directory, 'drill.sqlite');
    await writeFile(target, 'keep this drill');
    await assert.rejects(
      restoreSnapshot({ snapshot, target, protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.TARGET,
    );
    assert.equal(await readFile(target, 'utf8'), 'keep this drill');

    await assert.rejects(
      restoreSnapshot({ snapshot, target: snapshot, protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.TARGET,
    );
    await rm(live);
    await assert.rejects(
      restoreSnapshot({ snapshot, target: live + '-wal', protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.TARGET,
    );
    await assert.rejects(
      restoreSnapshot({ snapshot, target: live, protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.TARGET,
    );
    assert.equal(existsSync(live), false);

    await rm(target);
    const sidecar = target + '-wal';
    await writeFile(sidecar, 'keep this sidecar');
    await assert.rejects(
      restoreSnapshot({ snapshot, target, protectedPath: live }),
      (error) => error.exitCode === EXIT_CODES.TARGET,
    );
    assert.equal(await readFile(sidecar, 'utf8'), 'keep this sidecar');
    assert.equal(existsSync(target), false);
    await rm(sidecar);
    await restoreSnapshot({ snapshot, target, protectedPath: live });
    assert.equal((await stat(target)).size, (await stat(snapshot)).size);
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);
  });
});

test('输出目录不存在时失败，修复后可重试', async () => {
  await withTempDir(async (directory) => {
    const live = join(directory, 'live.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();
    const missing = join(directory, 'not-created');
    await assert.rejects(
      backupDatabase({ source: live, output: join(missing, 'backup.sqlite') }),
      (error) => error.exitCode === EXIT_CODES.DESTINATION,
    );
    assert.deepEqual(noTemporaryArtifacts(await readdir(directory)), []);
    await mkdir(missing);
    const result = await backupDatabase({ source: live, output: join(missing, 'backup.sqlite') });
    assert.equal(result.schemaVersion, 36);
    assert.deepEqual(noTemporaryArtifacts(await readdir(missing)), []);
  });
});

test('CLI 返回明确退出码且不打印敏感内容', async () => {
  await withTempDir(async (directory) => {
    const live = join(directory, 'live.sqlite');
    const snapshot = join(directory, 'backup.sqlite');
    const seed = seedDatabase(live);
    seed.db.close();

    const backup = runCli(['backup', '--source', live, '--out', snapshot], {
      DATABASE_PATH: live,
    });
    assert.equal(backup.status, 0, backup.stderr);
    assert.match(backup.stdout, /整库备份完成/);
    assert.match(backup.stdout, /完整性检查：ok/);
    assert.doesNotMatch(backup.stdout + backup.stderr, new RegExp(SECRET_NOTE));
    assert.doesNotMatch(backup.stdout + backup.stderr, new RegExp(SECRET_TOKEN));
    assert.doesNotMatch(backup.stdout + backup.stderr, new RegExp(SECRET_INVITE));

    const drill = join(directory, 'drill.sqlite');
    const restore = runCli(['restore', '--snapshot', snapshot, '--target', drill], {
      DATABASE_PATH: live,
    });
    assert.equal(restore.status, 0, restore.stderr);
    assert.match(restore.stdout, /离线恢复演练完成/);
    assert.doesNotMatch(restore.stdout + restore.stderr, new RegExp(SECRET_NOTE));

    const usage = runCli(['backup'], { DATABASE_PATH: live });
    assert.equal(usage.status, EXIT_CODES.USAGE);
    assert.match(usage.stderr, /--out/);

    const same = runCli(['backup', '--source', live, '--out', live], { DATABASE_PATH: live });
    assert.equal(same.status, EXIT_CODES.DESTINATION);
    assert.match(same.stderr, /不能与源数据库相同/);

    const corrupt = join(directory, 'corrupt.sqlite');
    await writeFile(corrupt, 'not sqlite');
    const bad = runCli(
      ['restore', '--snapshot', corrupt, '--target', join(directory, 'drill-2.sqlite')],
      { DATABASE_PATH: live },
    );
    assert.equal(bad.status, EXIT_CODES.VERIFY);

    const exists = runCli(['restore', '--snapshot', snapshot, '--target', drill], {
      DATABASE_PATH: live,
    });
    assert.equal(exists.status, EXIT_CODES.TARGET);
    assert.match(exists.stderr, /已存在/);
  });
});

test('DATA-03 加密整库异机恢复：原盘移除后核双账号、私密正文、图文、去重和测试授权解密', async () => {
  const { collect, recover } = await import('../scripts/offsite.mjs');
  const { randomBytes, createHash } = await import('node:crypto');
  const { createReadStream } = await import('node:fs');
  const { bangumiConnectionService } = await import('./bangumi-connection.mjs');
  const { importCompanion, companionImages } = await import('./companion.mjs');
  await withTempDir(async (dir) => {
    const src = join(dir, 'live.sqlite'),
      snap = join(dir, 'snapshot.sqlite'),
      target = join(dir, 'restored.sqlite');
    const { db, alphaSubjectId: subjectId, alphaEpisodeId: episodeId } = seedDatabase(src);
    const input = {
      id: crypto.randomUUID(),
      subjectId,
      episodeId,
      rows: [{ seconds: 42, text: '原图批次', image: 'data:image/jpeg;base64,/9j/2Q==' }],
    };
    let note,
      seen = false;
    const config = {
      origin: 'https://example.test',
      clientId: 'mock',
      clientSecret: 'mock',
      encryptionKey: randomBytes(32).toString('hex'),
      fetchImpl: async (url, options) => {
        if (url.endsWith('/oauth/access_token'))
          return Response.json({
            access_token: 'fixture-token',
            refresh_token: 'fixture-refresh',
            expires_in: 3600,
          });
        if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'test' });
        assert.equal(options.headers.Authorization, 'Bearer fixture-token');
        seen = true;
        if (options.method === 'PATCH') return new Response(null, { status: 204 });
        return Response.json({ total: 1, data: [{ episode: { id: 101 }, type: 2 }] });
      },
    };
    try {
      note = importCompanion(db, A, input);
      const service = bangumiConnectionService(db, config);
      const state = new URL(service.start(A, 'session').url).searchParams.get('state');
      await service.callback(A, 'session', new URLSearchParams({ state, code: 'test' }), () => {});
      service.setPreferences(A, { syncWatched: true });
    } finally {
      db.close();
    }
    await backupDatabase({ source: src, output: snap });
    const key = randomBytes(32),
      data = await readFile(snap);
    const meta = {
      name: 'daily-20261221-040000.sqlite',
      size: data.length,
      mtime: Date.now(),
      sha: createHash('sha256').update(data).digest('hex'),
    };
    const { file } = await collect({ dir, key, meta, open: () => createReadStream(snap) });
    await rm(src);
    await rm(snap);
    assert.ok(!(await readFile(file)).includes(Buffer.from(SECRET_NOTE)));
    await assert.rejects(recover({ file, key: randomBytes(32), target }));
    assert.ok(!existsSync(target));
    const result = await recover({ file, key, target });
    assert.equal(result.integrity, 'ok');
    assert.equal(result.foreignKeys, 'ok');
    await assert.rejects(recover({ file, key, target }));
    const restored = openDatabase(target);
    try {
      assert.equal(restored.prepare('SELECT count(*) n FROM account_credentials').get().n, 2);
      assert.ok(
        JSON.stringify(restored.prepare('SELECT * FROM note_revisions').all()).includes(
          SECRET_NOTE,
        ),
      );
      assert.equal(importCompanion(restored, A, input).id, note.id);
      assert.equal(companionImages(restored, A, note.id)[0].image, input.rows[0].image);
      assert.equal(
        (await bangumiConnectionService(restored, config).syncEpisodes(A, subjectId, { episodeId }))
          .ok,
        true,
      );
      assert.equal(seen, true);
    } finally {
      restored.close();
    }
  });
});

test('DATA-03 v35 旧快照可离线恢复升级，v36 缺失举报关联表必须拒收', async () => {
  await withTempDir(async (dir) => {
    const source = join(dir, 'v35.sqlite'),
      output = join(dir, 'copy.sqlite'),
      target = join(dir, 'restore.sqlite');
    const { db } = seedDatabase(source);
    db.exec('DROP TABLE feedback_reports;DELETE FROM schema_migrations WHERE version=36');
    db.close();
    assert.equal((await backupDatabase({ source, output })).schemaVersion, 35);
    assert.equal((await restoreSnapshot({ snapshot: output, target })).schemaVersion, 35);
    const restored = openDatabase(target);
    try {
      assert.equal(restored.prepare('select count(*) n from feedback_reports').get().n, 0);
      assert.equal(restored.prepare('select count(*) n from account_credentials').get().n, 2);
      restored.exec('DROP TABLE feedback_reports');
    } finally {
      restored.close();
    }
    await assert.rejects(
      backupDatabase({ source: target, output: join(dir, 'bad.sqlite') }),
      /feedback_reports/,
    );
  });
});

test('DATA-06 升级写入 36 中断时回滚，重启两次保留全部旧表及后续写入', async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'upgrade.sqlite');
    const { db, alphaOverall } = seedDatabase(path);
    // Reconstruct the predecessor schema by reversing only migration 036.
    db.exec(`DROP TABLE feedback_reports; DELETE FROM schema_migrations WHERE version=36;
 CREATE TRIGGER interrupt BEFORE INSERT ON schema_migrations WHEN NEW.version=36
 BEGIN SELECT RAISE(ABORT,'synthetic migration interruption'); END;`);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
    const snapshot = (conn) =>
      tables.map(({ name }) =>
        conn
          .prepare(
            'SELECT * FROM "' +
              name.replaceAll('"', '""') +
              '"' +
              (name === 'schema_migrations' ? ' WHERE version<=35' : ''),
          )
          .all()
          .map((r) => JSON.stringify(r))
          .sort(),
      );
    const version = (conn) =>
      conn.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v;
    assert.equal(version(db), 35);
    const expected = snapshot(db);
    db.close();
    assert.throws(() => openDatabase(path), /synthetic migration interruption/);
    const stuck = new DatabaseSync(path);
    try {
      assert.equal(version(stuck), 35);
      assert.equal(
        stuck.prepare("SELECT 1 FROM sqlite_schema WHERE name='feedback_reports'").get(),
        undefined,
      );
      assert.deepEqual(snapshot(stuck), expected);
      stuck.exec('DROP TRIGGER interrupt');
    } finally {
      stuck.close();
    }
    const { getNote, saveDraft } = await import('./personal.mjs');
    const upgraded = openDatabase(path);
    try {
      assert.equal(version(upgraded), 36);
      assert.deepEqual(snapshot(upgraded), expected);
      const note = getNote(upgraded, A, alphaOverall.noteId);
      assert.equal(note.published.id, alphaOverall.revisionId);
      saveDraft(upgraded, A, note.id, { expectedVersion: note.version, body: '新版继续补写' });
    } finally {
      upgraded.close();
    }
    const reopened = openDatabase(path);
    try {
      assert.equal(
        reopened.prepare('SELECT count(*) n FROM schema_migrations WHERE version=36').get().n,
        1,
      );
      const note = getNote(reopened, A, alphaOverall.noteId);
      assert.equal(note.draft.body, '新版继续补写');
      assert.equal(note.published.id, alphaOverall.revisionId);
      assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      reopened.close();
    }
  });
});
