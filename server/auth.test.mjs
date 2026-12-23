import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './database.mjs';
import { loadRuntimeConfig, completeRuntimeConfig } from './config.mjs';
import {
  KDF_DEFAULTS,
  cleanupAuthRecords,
  createAdminAccount,
  createAuthLimiter,
  requestSource,
  createAuthService,
  createKdfGate,
  hashPassword,
  issueInvite,
  revokeInvite,
  revokeUserSessions,
  sessionCookie,
} from './auth.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { createNote } from './personal.mjs';
import { InputError } from './catalog.mjs';
import { storeBundle } from './catalog.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';

const PASSWORD = 'correct horse battery staple';
const FAST_KDF = { N: 1024, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const inviteConfig = () =>
  loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: 'https://notes.example.com',
  });

test('v29 migrates from empty and v12 databases and keeps local-user credential-free', () => {
  const empty = openDatabase(':memory:');
  try {
    assert.equal(empty.prepare('SELECT MAX(version) v FROM schema_migrations').get().v, 36);
    assert.ok(empty.prepare("SELECT 1 FROM sqlite_master WHERE name='auth_sessions'").get());
    assert.ok(empty.prepare("SELECT 1 FROM sqlite_master WHERE name='invite_codes'").get());
    assert.ok(empty.prepare("SELECT 1 FROM sqlite_master WHERE name='account_credentials'").get());
    assert.equal(
      empty.prepare('SELECT count(*) n FROM account_credentials WHERE user_id=?').get(LOCAL_USER_ID)
        .n,
      0,
    );
    assert.equal(
      empty.prepare('SELECT role FROM users WHERE id=?').get(LOCAL_USER_ID).role,
      'member',
    );
  } finally {
    empty.close();
  }
  const dir = mkdtempSync(join(tmpdir(), 'auth-migration-'));
  try {
    const file = join(dir, 'v12.sqlite');
    let db = openDatabase(file);
    db.exec(`
      PRAGMA foreign_keys=OFF;
      DROP TRIGGER auth_email_invalidate_password_change;
      DROP TABLE auth_email_deliveries;
      DROP TABLE auth_email_challenges;
      DROP TABLE account_emails;
      DROP INDEX public_catalog_votes;
      DROP TRIGGER catalog_score_new;
      DROP TRIGGER catalog_score_subject;
      DROP TRIGGER catalog_score_distribution;
      DROP TRIGGER catalog_score_revised;
      DROP TRIGGER catalog_score_removed;
      DROP TABLE catalog_score_order;
      DROP VIEW catalog_score_source;
      DROP TRIGGER clear_unwatched_retry;
      DROP TRIGGER clear_disabled_rating;
      DROP TABLE bangumi_rating_retries;
      DROP TABLE bangumi_watched_retries;
      DROP TABLE catalog_refresh;
      DROP TABLE detail_failures;
      DROP TABLE detail_cooldown;
      DROP TABLE detail_recovery;
      DROP TABLE subject_title_search;
      DROP TABLE subject_title_keys;
      DROP TABLE companion_batches;
      DROP TABLE bangumi_private_subjects;
      DROP TABLE restore_sync;
      DROP TRIGGER active_login;
      DROP TABLE activity;
      DROP TABLE operations;
      DROP TABLE hidden_replies;
      DROP TABLE avatars;
      DROP TABLE bangumi_writes;
      DROP TABLE bangumi_collection_jobs;
      DROP TABLE bangumi_connections;
      DROP TABLE IF EXISTS feedback_reports; DROP TABLE search_term_works; DROP TABLE search_terms; DROP TABLE desktop_grants; DROP TABLE handbook_versions; DROP TABLE series_feedback; DROP TABLE viewing_steps; DROP TABLE viewing_guides;
      DROP VIEW archive_series; DROP TABLE series_overrides; DROP TABLE series_links; DROP TABLE removed_releases;
      DROP TABLE announcement_reads;
      DROP TABLE announcements;
      DROP TABLE feedback;
      DROP TABLE community_notifications;
      DROP TABLE impression_replies;
      DROP TABLE impression_likes;
      DROP TABLE follower_revisions;
      DROP TABLE follower_drafts;
      DROP TABLE user_follows;
      DROP TABLE account_preferences;
      DROP INDEX ratings_subject_current;
      DROP TABLE auth_sessions;
      DROP TABLE invite_codes;
      DROP TABLE account_credentials;
      ALTER TABLE users DROP COLUMN role;
      DELETE FROM schema_migrations WHERE version > 12;
      PRAGMA foreign_keys=ON;
    `);
    db.close();
    db = openDatabase(file);
    assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v, 36);
    assert.equal(db.prepare('SELECT id FROM users').all().length, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM account_credentials').get().n, 0);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('password KDF records version, per-account salt and production parameters', async () => {
  assert.equal(KDF_DEFAULTS.N, 2 ** 17);
  assert.equal(KDF_DEFAULTS.r, 8);
  assert.equal(KDF_DEFAULTS.p, 1);
  const one = await hashPassword(PASSWORD);
  const two = await hashPassword(PASSWORD);
  assert.equal(one.kdfVersion, 1);
  assert.equal(one.kdfN, 2 ** 17);
  assert.equal(one.kdfR, 8);
  assert.equal(one.kdfP, 1);
  assert.equal(one.passwordHash.length, 64);
  assert.notEqual(one.passwordSalt, two.passwordSalt);
  assert.notEqual(one.passwordHash, two.passwordHash);
});

test('invite redemption is atomic, single use, and old sessions are revoked', async () => {
  const db = openDatabase(':memory:');
  const config = inviteConfig();
  let clock = Date.now();
  const service = createAuthService(db, {
    config,
    kdfOptions: FAST_KDF,
    limiter: createAuthLimiter({ accountLimit: 20 }),
    now: () => new Date(clock),
  });
  try {
    const invite = issueInvite(db, { now: new Date(clock), days: 7 });
    assert.equal(invite.code.length >= 43, true);
    const stored = db.prepare('SELECT * FROM invite_codes').get();
    assert.equal(stored.code_hash.length, 64);
    assert.notEqual(stored.code_hash, invite.code);
    assert.equal(
      db.prepare('SELECT count(*) n FROM invite_codes WHERE code_hash=?').get(invite.code).n,
      0,
    );
    const first = await service.redeem(
      {
        inviteCode: invite.code,
        username: '  Alice_01 ',
        displayName: ' 爱丽丝 ',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
      null,
    );
    assert.equal(first.user.username, 'alice_01');
    assert.equal(first.user.displayName, '爱丽丝');
    assert.equal(first.user.role, 'member');
    assert.equal(service.sessionRecord(first.token).user.id, first.user.id);
    await assert.rejects(
      () =>
        service.redeem(
          {
            inviteCode: invite.code,
            username: 'bob_02',
            displayName: '鲍勃',
            password: PASSWORD,
            confirmPassword: PASSWORD,
          },
          null,
        ),
      (error) => error.code === 'INVALID_INVITE',
    );
    const expired = issueInvite(db, { now: new Date(clock - 8 * 86400000), days: 1 });
    await assert.rejects(
      () =>
        service.redeem(
          {
            inviteCode: expired.code,
            username: 'bob_02',
            displayName: '鲍勃',
            password: PASSWORD,
            confirmPassword: PASSWORD,
          },
          null,
        ),
      (error) => error.code === 'INVALID_INVITE',
    );
    const revoked = issueInvite(db, { now: new Date(clock), days: 7 });
    revokeInvite(db, { code: revoked.code, now: new Date(clock) });
    await assert.rejects(
      () =>
        service.redeem(
          {
            inviteCode: revoked.code,
            username: 'bob_02',
            displayName: '鲍勃',
            password: PASSWORD,
            confirmPassword: PASSWORD,
          },
          null,
        ),
      (error) => error.code === 'INVALID_INVITE',
    );
    const secondInvite = issueInvite(db, { now: new Date(clock), days: 7 });
    await assert.rejects(
      () =>
        service.redeem(
          {
            inviteCode: secondInvite.code,
            username: 'ALICE_01',
            displayName: '另一个',
            password: PASSWORD,
            confirmPassword: PASSWORD,
          },
          null,
        ),
      (error) => error.code === 'USERNAME_TAKEN',
    );
    assert.equal(
      db.prepare('SELECT used_at FROM invite_codes WHERE id=?').get(secondInvite.id).used_at,
      null,
    );
    const login = await service.login({ username: 'alice_01', password: PASSWORD }, first.token);
    assert.equal(service.sessionRecord(first.token), null);
    assert.equal(service.sessionRecord(login.token).user.id, first.user.id);
    const revokedSessions = revokeUserSessions(db, 'alice_01');
    assert.equal(revokedSessions.revoked, 1);
    assert.equal(service.sessionRecord(login.token), null);
    clock += 8 * 86400000;
    assert.equal(service.sessionRecord(login.token), null);
    const result = cleanupAuthRecords(db, { now: new Date(clock) });
    assert.ok(result.sessions >= 1);
    service.logout(first.user.id, login.token);
    assert.equal(db.prepare('SELECT count(*) n FROM account_credentials').get().n, 1);
    assert.equal(
      db.prepare('SELECT count(*) n FROM account_credentials WHERE password_hash=?').get(PASSWORD)
        .n,
      0,
    );
    assert.equal(
      db.prepare('SELECT count(*) n FROM auth_sessions WHERE token_hash=?').get(login.token).n,
      0,
    );
  } finally {
    db.close();
  }
});

test('unknown users do equivalent KDF work and failures share INVALID_CREDENTIALS', async () => {
  const db = openDatabase(':memory:');
  const config = inviteConfig();
  const service = createAuthService(db, {
    config,
    kdfOptions: FAST_KDF,
    limiter: createAuthLimiter({ accountLimit: 20 }),
  });
  try {
    await createAdminAccount(db, {
      username: 'root_admin',
      displayName: 'Root',
      password: PASSWORD,
      kdfOptions: FAST_KDF,
    });
    await assert.rejects(
      service.login({ username: 'root_admin', password: 'wrong password here' }, null),
      (error) => error.status === 401 && error.code === 'INVALID_CREDENTIALS',
    );
    await assert.rejects(
      service.login({ username: 'missing_user', password: PASSWORD }, null),
      (error) => error.status === 401 && error.code === 'INVALID_CREDENTIALS',
    );
  } finally {
    db.close();
  }
});

test('rate limiter is bounded and returns Retry-After; KDF queue is bounded', async () => {
  const limiter = createAuthLimiter({
    accountLimit: 1,
    maxKeys: 2,
    windowMs: 60_000,
    now: () => 1000,
  });
  limiter.take('one');
  assert.throws(
    () => limiter.take('one'),
    (error) => error.status === 429 && error.code === 'RATE_LIMITED' && error.retryAfter >= 1,
  );
  limiter.take('two');
  limiter.take('three');
  assert.ok(limiter.size() <= 2);
  const gate = createKdfGate({ maxConcurrent: 1, maxQueue: 1 });
  let release;
  const first = gate.run(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  const second = gate.run(async () => 'second');
  await assert.rejects(
    gate.run(async () => 'third'),
    (error) => error.code === 'RATE_LIMITED',
  );
  release('first');
  assert.equal(await first, 'first');
  assert.equal(await second, 'second');
});

test('limits count per source, so one source cannot lock out everyone or a single account', () => {
  let clock = 1000;
  const limiter = createAuthLimiter({
    accountLimit: 2,
    sourceLimit: 4,
    sharedLimit: 5,
    now: () => clock,
  });
  const limited = (key, source) =>
    assert.throws(
      () => limiter.take(key, source),
      (error) => error.code === 'RATE_LIMITED',
    );
  for (let i = 0; i < 4; i++) limiter.take('login:junk' + i, '203.0.113.1');
  limited('login:alice', '203.0.113.1');
  limiter.take('login:alice', '198.51.100.1');
  // 同一来源反复猜一个账号会被拦下，被拦的请求不占账号的共用额度。
  limiter.take('login:alice', '203.0.113.2');
  limiter.take('login:alice', '203.0.113.2');
  limited('login:alice', '203.0.113.2');
  limited('login:alice', '203.0.113.2');
  limiter.take('login:alice', '198.51.100.1');
  limiter.take('login:alice', '198.51.100.2');
  // 所有来源合计仍有上限，防止分散来源猜密码。
  limited('login:alice', '198.51.100.3');
  clock += 60_000;
  limiter.take('login:alice', '203.0.113.1');
});

test('request source trusts only the entry written by the loopback proxy', () => {
  const source = (remoteAddress, forwarded) =>
    requestSource({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } });
  assert.equal(source('127.0.0.1', '203.0.113.7'), '203.0.113.7');
  assert.equal(source('::ffff:127.0.0.1', '1.1.1.1, 203.0.113.7'), '203.0.113.7');
  assert.equal(source('203.0.113.9', '1.1.1.1'), '203.0.113.9');
  assert.equal(source('127.0.0.1', 'not-an-ip'), '127.0.0.1');
  assert.equal(source('127.0.0.1', undefined), '127.0.0.1');
  assert.equal(source('127.0.0.1', '2001:db8:1:2:aaaa::1'), '2001:db8:1:2');
  assert.equal(source('127.0.0.1', '2001:db8::1'), '2001:db8:0:0');
  assert.equal(
    source('127.0.0.1', '2001:0db8:0001:0002::9'),
    source('127.0.0.1', '2001:db8:1:2:ffff::1'),
  );
});

test('logout requires the bound user id and cookie attributes match the origin', async () => {
  const db = openDatabase(':memory:');
  const config = inviteConfig();
  const service = createAuthService(db, {
    config,
    kdfOptions: FAST_KDF,
    limiter: createAuthLimiter({ accountLimit: 20 }),
  });
  try {
    const invite = issueInvite(db);
    const result = await service.redeem(
      {
        inviteCode: invite.code,
        username: 'cookie_user',
        displayName: 'Cookie',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
      null,
    );
    const cookie = sessionCookie(result.token, config);
    assert.match(cookie, /^__Host-paper-screen-session=/);
    assert.match(cookie, /; Path=\//);
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; SameSite=Lax/);
    assert.match(cookie, /; Secure/);
    assert.doesNotMatch(cookie, /Domain=/);
    assert.match(cookie, /; Max-Age=604800/);
    assert.throws(
      () => service.logout(null, result.token),
      (error) => error.code === 'EXPECTED_USER_REQUIRED',
    );
    assert.throws(
      () => service.logout('someone-else', result.token),
      (error) => error.code === 'ACCOUNT_CHANGED',
    );
    service.logout(result.user.id, result.token);
    assert.equal(service.sessionRecord(result.token), null);
  } finally {
    db.close();
  }
});

test('CLI creates an admin, shows an invite only once, revokes it and sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auth-cli-'));
  const dbPath = join(dir, 'auth.sqlite');
  const cli = fileURLToPath(new URL('./auth-cli.mjs', import.meta.url));
  const run = (args, input) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      input: input ?? '',
      env: { ...process.env, DATABASE_PATH: dbPath },
    });
  try {
    const created = run(
      ['create-admin', '--username', 'maintainer', '--display-name', '维护者', '--password-stdin'],
      PASSWORD + '\n',
    );
    assert.equal(created.status, 0, created.stderr);
    const admin = JSON.parse(created.stdout);
    assert.equal(admin.role, 'admin');
    const issued = run(['invite', 'issue', '--days', '7']);
    assert.equal(issued.status, 0, issued.stderr);
    const invite = JSON.parse(issued.stdout);
    assert.ok(invite.inviteCode);
    assert.ok(invite.inviteId);
    const db = openDatabase(dbPath);
    assert.equal(
      db.prepare('SELECT count(*) n FROM invite_codes WHERE code_hash=?').get(invite.inviteCode).n,
      0,
    );
    assert.equal(db.prepare('SELECT count(*) n FROM invite_codes').get().n, 1);
    db.close();
    const revoked = run(['invite', 'revoke', invite.inviteCode]);
    assert.equal(revoked.status, 0, revoked.stderr);
    assert.equal(JSON.parse(revoked.stdout).revoked, true);
    const sessions = run(['sessions', 'revoke', 'maintainer']);
    assert.equal(sessions.status, 0, sessions.stderr);
    assert.equal(JSON.parse(sessions.stdout).user.username, 'maintainer');
    const finalDb = openDatabase(dbPath);
    assert.ok(
      finalDb.prepare('SELECT revoked_at FROM invite_codes WHERE id=?').get(invite.inviteId)
        .revoked_at,
    );
    finalDb.close();
    assert.ok(existsSync(dbPath));
    assert.equal(readFileSync(dbPath).includes(Buffer.from(PASSWORD)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runtime configuration fails closed for production and HTTP origins', () => {
  assert.throws(
    () => loadRuntimeConfig({ NODE_ENV: 'production', APP_MODE: 'local' }),
    /APP_MODE=invite/,
  );
  assert.throws(
    () => loadRuntimeConfig({ NODE_ENV: 'production', APP_MODE: 'invite' }),
    /APP_ORIGIN/,
  );
  assert.throws(
    () =>
      loadRuntimeConfig({
        NODE_ENV: 'production',
        APP_MODE: 'invite',
        APP_ORIGIN: 'http://127.0.0.1:5173',
        AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
      }),
    /HTTPS/,
  );
  assert.throws(
    () =>
      loadRuntimeConfig({
        APP_MODE: 'invite',
        APP_ORIGIN: 'http://127.0.0.1:5173',
      }),
    /AUTH_ALLOW_INSECURE_LOOPBACK/,
  );
  assert.throws(
    () =>
      loadRuntimeConfig({
        APP_MODE: 'invite',
        APP_ORIGIN: 'https://example.com/app',
      }),
    /path/,
  );
  const valid = loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: 'https://notes.example.com',
  });
  assert.equal(valid.mode, 'invite');
  assert.equal(valid.secureCookies, true);
  const dev = loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: 'http://127.0.0.1:5173',
    AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
  });
  assert.equal(dev.secureCookies, false);
  assert.equal(dev.allowInsecureLoopback, true);
  const partial = completeRuntimeConfig({
    mode: 'invite',
    appOrigin: 'https://notes.example.com',
  });
  assert.equal(partial.appHost, 'notes.example.com');
  assert.equal(partial.sessionCookieName, '__Host-paper-screen-session');
});

test('production index refuses invalid configuration before listening', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const base = { ...process.env };
  delete base.APP_ORIGIN;
  delete base.AUTH_ALLOW_INSECURE_LOOPBACK;
  const run = (extra) =>
    spawnSync(process.execPath, [join(root, 'server', 'index.mjs')], {
      cwd: root,
      env: { ...base, NODE_ENV: 'production', ...extra },
      encoding: 'utf8',
      timeout: 10_000,
    });
  const local = run({ APP_MODE: 'local' });
  assert.notEqual(local.status, 0);
  assert.match(local.stderr, /APP_MODE=invite/);
  const missingOrigin = run({ APP_MODE: 'invite' });
  assert.notEqual(missingOrigin.status, 0);
  assert.match(missingOrigin.stderr, /APP_ORIGIN/);
  const insecure = run({
    APP_MODE: 'invite',
    APP_ORIGIN: 'http://127.0.0.1:5173',
    AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
  });
  assert.notEqual(insecure.status, 0);
  assert.match(insecure.stderr, /HTTPS/);
});

test('personal CLI requires an explicit target in invite mode and dry-run leaves no rows', () => {
  const db = openDatabase(':memory:');
  try {
    const user = ['user_cli_target', 'Target', new Date().toISOString(), 'member'];
    db.prepare('INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,?)').run(...user);
    const backup = {
      format: 'paper-screen-personal',
      version: 2,
      exportedAt: new Date().toISOString(),
      owner: 'user_cli_target',
      data: {
        subjects: [],
        episodes: [],
        notes: [],
        drafts: [],
        revisions: [],
        collections: [],
        progress: [],
        watches: [],
        ratings: [],
      },
    };
    const result = restorePersonal(db, backup, {
      dryRun: true,
      userId: 'user_cli_target',
    });
    assert.equal(result.dryRun, true);
    assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 0);
    assert.throws(() => restorePersonal(db, backup, { userId: 'missing' }), InputError);
  } finally {
    db.close();
  }
});

test('maintenance CLI requires and resolves the explicit user in invite mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'targeted-import-'));
  const dbPath = join(dir, 'target.sqlite');
  const backupPath = join(dir, 'backup.json');
  const outputPath = join(dir, 'export.json');
  const db = openDatabase(dbPath);
  db.prepare(
    "INSERT INTO users(id,display_name,created_at,role) VALUES('user_target','Target',?,'member')",
  ).run(new Date().toISOString());
  db.close();
  writeFileSync(
    backupPath,
    JSON.stringify({
      format: 'paper-screen-personal',
      version: 2,
      exportedAt: new Date().toISOString(),
      owner: 'old-owner',
      data: {
        subjects: [],
        episodes: [],
        notes: [],
        drafts: [],
        revisions: [],
        collections: [],
        progress: [],
        watches: [],
        ratings: [],
      },
    }),
  );
  const cli = fileURLToPath(new URL('./personal-cli.mjs', import.meta.url));
  const run = (args) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: { ...process.env, APP_MODE: 'invite', DATABASE_PATH: dbPath },
    });
  try {
    assert.equal(run(['restore', backupPath, '--dry-run']).status, 1);
    const dry = run(['restore', backupPath, '--dry-run', '--user', 'user_target']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).dryRun, true);
    const restore = run(['restore', backupPath, '--user', 'user_target']);
    assert.equal(restore.status, 0, restore.stderr);
    assert.equal(JSON.parse(restore.stdout).notes, 0);
    const exported = run(['export', outputPath, '--user', 'user_target']);
    assert.equal(exported.status, 0, exported.stderr);
    assert.equal(JSON.parse(readFileSync(outputPath, 'utf8')).owner, 'user_target');
    const target = openDatabase(dbPath);
    try {
      assert.equal(target.prepare('SELECT count(*) n FROM notes').get().n, 0);
    } finally {
      target.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('targeted import rolls back on a primary-key conflict with another account', () => {
  const source = openDatabase(':memory:');
  const target = openDatabase(':memory:');
  try {
    const sid = storeBundle(source, {
      subject: { id: 1, type: 2, name: '旧库作品' },
      episodes: [],
      characters: [],
      persons: [],
    });
    const note = createNote(source, LOCAL_USER_ID, {
      subjectId: sid,
      scope: 'overall',
      body: '旧库记录',
    });
    const backup = exportPersonal(source, LOCAL_USER_ID);
    const now = new Date().toISOString();
    target
      .prepare(
        "INSERT INTO users(id,display_name,created_at,role) VALUES('user_b','B',?,'member'),('user_c','C',?,'member')",
      )
      .run(now, now);
    const targetSubject = storeBundle(target, {
      subject: { id: 1, type: 2, name: '旧库作品' },
      episodes: [],
      characters: [],
      persons: [],
    });
    target
      .prepare(
        'INSERT INTO notes(id,user_id,subject_id,episode_id,scope,created_at,version,updated_at) VALUES(?,?,?,NULL,?,?,?,?)',
      )
      .run(note.id, 'user_c', targetSubject, 'overall', now, note.version, now);
    assert.throws(
      () => restorePersonal(target, backup, { userId: 'user_b' }),
      (error) => error.status === 409,
    );
    assert.equal(target.prepare("SELECT count(*) n FROM notes WHERE user_id='user_b'").get().n, 0);
    assert.equal(
      target.prepare('SELECT user_id FROM notes WHERE id=?').get(note.id).user_id,
      'user_c',
    );
    assert.equal(target.prepare('SELECT count(*) n FROM note_drafts').get().n, 0);
  } finally {
    source.close();
    target.close();
  }
});

test('targeted import rejects a revision owned by another account', () => {
  const target = openDatabase(':memory:');
  try {
    const now = new Date().toISOString();
    target
      .prepare(
        "INSERT INTO users(id,display_name,created_at,role) VALUES('user_b','B',?,'member'),('user_c','C',?,'member')",
      )
      .run(now, now);
    const sid = storeBundle(target, {
      subject: { id: 1, type: 2, name: '作品' },
      episodes: [],
      characters: [],
      persons: [],
    });
    const note = createNote(target, 'user_c', {
      subjectId: sid,
      scope: 'overall',
      body: '其他账号的版本',
    });
    target
      .prepare(
        "INSERT INTO note_revisions(id,note_id,version,state,body,feeling,scenes,is_public,spoiler,created_at,title,score_snapshot) VALUES('revision_foreign',?,1,'published','',NULL,'[]',0,NULL,'','',NULL)",
      )
      .run(note.id);
    const backup = {
      format: 'paper-screen-personal',
      version: 2,
      exportedAt: now,
      owner: 'user_b',
      data: {
        subjects: [
          {
            id: 'subject_source',
            bangumi_id: 1,
            name: '作品',
            name_cn: '',
            air_date: null,
            nsfw: 0,
          },
        ],
        episodes: [],
        notes: [],
        drafts: [],
        revisions: [],
        collections: [],
        progress: [],
        watches: [],
        ratings: [
          {
            id: 'rating_foreign',
            user_id: 'user_b',
            subject_id: 'subject_source',
            score: 8,
            rated_at: now,
            revision_id: 'revision_foreign',
          },
        ],
      },
    };
    assert.throws(
      () => restorePersonal(target, backup, { userId: 'user_b' }),
      (error) => error.status === 409,
    );
    assert.equal(
      target.prepare("SELECT count(*) n FROM overall_ratings WHERE user_id='user_b'").get().n,
      0,
    );
  } finally {
    target.close();
  }
});

test('session cleanup removes expired rows without exposing secrets', () => {
  const db = openDatabase(':memory:');
  try {
    const now = new Date();
    const invite = issueInvite(db, { now: new Date(now.getTime() - 40 * 86400000), days: 7 });
    assert.ok(invite.id);
    db.prepare("INSERT INTO auth_sessions VALUES('s','local-user',?,?,?,NULL)").run(
      'a'.repeat(64),
      new Date(now.getTime() - 40 * 86400000).toISOString(),
      new Date(now.getTime() - 39 * 86400000).toISOString(),
    );
    const result = cleanupAuthRecords(db, { now });
    assert.ok(result.sessions >= 1);
    assert.ok(result.invites >= 1);
    assert.equal(db.prepare('SELECT count(*) n FROM auth_sessions').get().n, 0);
  } finally {
    db.close();
  }
});
