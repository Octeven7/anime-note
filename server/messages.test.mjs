import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import * as messages from './messages.mjs';

test('v29 升级后删除版本公告，重启不重发，保留其他公告的已读状态', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dango-releases-'));
  const file = join(dir, 'test.sqlite');
  let db = openDatabase(file);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    'DROP TABLE IF EXISTS feedback_reports; DROP TABLE search_term_works; DROP TABLE search_terms; DROP TABLE desktop_grants; DROP TABLE handbook_versions; DROP TABLE series_feedback; DROP TABLE viewing_steps; DROP TABLE viewing_guides; DROP TRIGGER remember_removed_release; DROP VIEW archive_series; DROP TABLE series_overrides; DROP TABLE series_links; DROP TABLE removed_releases; DELETE FROM schema_migrations WHERE version>=30',
  );
  db.prepare("INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'member')").run(
    'reader',
    '测试',
    '2020-01-01',
  );
  const other = messages.createAnnouncement(db, { title: '保留', body: '测试', publish: true });
  messages.markAnnouncements(db, 'reader', { ids: [other.id], mark: 'read' });
  db.close();
  db = openDatabase(file);
  const release = {
    notes: [{ version: '0.3.7', title: '测试', body: '公告' }],
    appVersion: '0.3.7',
  };
  assert.equal(messages.syncReleaseNotes(db, release), 1);
  messages.deleteAnnouncement(db, 'release-v0.3.7');
  db.close();
  db = openDatabase(file);
  assert.equal(messages.syncReleaseNotes(db, release), 0);
  assert.equal(messages.announcements(db, 'reader').unreadCount, 0);
  assert.deepEqual(
    messages.announcements(db, 'reader').items.map((i) => i.id),
    [other.id],
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

function setup() {
  const db = openDatabase(':memory:');
  const add = db.prepare(
    "INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'member')",
  );
  add.run('user_old', '老用户', '2026-01-01T00:00:00.000Z');
  return { db, add };
}
const params = (q = '') => new URLSearchParams(q);

test('REL 0.4.0 升级只增加一条公告，保留旧版定稿，重启不重弹', (t) => {
  const { db } = setup();
  t.after(() => db.close());
  const release = messages.loadReleaseNotes();
  const id = 'release-v0.4.0';
  const old = 'release-v0.3.9';
  const note = release.notes.filter((n) => n.version === '0.4.0');
  assert.equal(note.length, 1);
  assert.ok(note[0].title.endsWith('｜v0.4.0'));
  for (const keyword of ['0.3.10', '0.4.1', '名场面描述', '待同步'])
    assert.ok(note[0].body.includes(keyword), keyword);
  messages.syncReleaseNotes(db, { ...release, appVersion: '0.3.9' });
  messages.updateAnnouncement(db, old, { title: '旧版定稿', body: '原文', publish: true });
  messages.markAnnouncements(db, 'user_old', { all: true, mark: 'read' });
  const get = () => messages.announcements(db, 'user_old');
  const previous = get().items.find((x) => x.id === old);
  assert.equal(previous.read, true);
  const target = { ...release, appVersion: '0.4.0' };
  assert.equal(messages.syncReleaseNotes(db, target), 1);
  assert.equal(get().unreadCount, 1);
  assert.deepEqual(get().items.find((x) => x.id === old), previous);
  messages.markAnnouncements(db, 'user_old', { ids: [id], mark: 'shown' });
  messages.markAnnouncements(db, 'user_old', { ids: [id], mark: 'read' });
  const saved = get().items.find((x) => x.id === id);
  assert.ok(saved.shownAt && saved.read && saved.popup);
  assert.equal(messages.syncReleaseNotes(db, target), 0);
  assert.deepEqual(get().items.find((x) => x.id === id), saved);
  assert.equal(get().unreadCount, 0);
});

test('release notes seed once up to the app version and survive admin edits', () => {
  const { db } = setup();
  const notes = [
    { version: '0.3.7', title: '新版', body: '- 一' },
    { version: '0.4.0', title: '未来', body: '- 二' },
  ];
  assert.equal(messages.syncReleaseNotes(db, { notes, appVersion: '0.3.7' }), 1);
  messages.updateAnnouncement(db, 'release-v0.3.7', { title: '改过', body: '- 一', publish: true });
  assert.equal(messages.syncReleaseNotes(db, { notes, appVersion: '0.3.7' }), 0);
  const list = messages.announcements(db, 'user_old');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].title, '改过');
  assert.equal(list.unreadCount, 1);
  messages.markAnnouncements(db, 'user_old', { ids: ['release-v0.3.7'], mark: 'read' });
  messages.deleteAnnouncement(db, 'release-v0.3.7');
  assert.equal(messages.syncReleaseNotes(db, { notes, appVersion: '0.4.0' }), 1);
  assert.deepEqual(
    messages.adminAnnouncements(db).items.map((a) => a.id),
    ['release-v0.4.0'],
  );
  assert.equal(db.prepare('SELECT count(*) n FROM announcement_reads').get().n, 0);
});

test('shown keeps unread, read clears it; newer accounts skip older announcements', () => {
  const { db, add } = setup();
  const { id } = messages.createAnnouncement(db, { title: 'A', body: 'x', publish: true });
  messages.createAnnouncement(db, { title: '草稿', body: 'y' });
  add.run('user_new', '新用户', '2999-01-01T00:00:00.000Z');
  assert.equal(messages.announcements(db, 'user_new').unreadCount, 0);
  assert.equal(messages.announcements(db, 'user_new').items[0].read, true);

  let r = messages.markAnnouncements(db, 'user_old', { ids: [id], mark: 'shown' });
  assert.equal(r.unreadCount, 1);
  const item = messages.announcements(db, 'user_old').items[0];
  assert.ok(item.shownAt);
  assert.equal(item.read, false);
  r = messages.markAnnouncements(db, 'user_old', { all: true, mark: 'read' });
  assert.equal(r.unreadCount, 0);
  assert.equal(messages.announcements(db, 'user_old').items.length, 1, 'drafts hidden');

  const admin = messages.adminAnnouncements(db).items.find((a) => a.id === id);
  assert.equal(admin.reads, 1);
  assert.equal(admin.shown, 1);
  messages.updateAnnouncement(db, id, { title: 'A', body: 'x', publish: false });
  assert.equal(messages.announcements(db, 'user_old').items.length, 0);
  assert.throws(() => messages.markAnnouncements(db, 'user_old', { ids: [id], mark: 'nope' }));
});

test('feedback is validated, rate limited and handled by admins', () => {
  const { db } = setup();
  assert.throws(() => messages.submitFeedback(db, 'user_old', { kind: 'bug', body: '  ' }));
  assert.throws(() => messages.submitFeedback(db, 'user_old', { kind: 'x', body: 'a' }));
  const { id } = messages.submitFeedback(
    db,
    'user_old',
    { kind: 'bug', body: '搜索没反应', page: '/catalog?q=a', appVersion: 'v0.3.7' },
    { userAgent: 'UA' },
  );
  const hidden = messages.submitFeedback(
    db,
    'user_old',
    { kind: 'idea', body: '想要导出', page: '/x', includeContext: false },
    { userAgent: 'UA' },
  );
  let list = messages.adminFeedback(db, params('status=open'));
  assert.equal(list.open, 2);
  const withoutContext = list.items.find((f) => f.id === hidden.id);
  assert.equal(list.items.find((f) => f.id === id).page, '/catalog');
  assert.equal(withoutContext.appVersion, null);
  assert.equal(withoutContext.page, null);
  assert.equal(withoutContext.userAgent, null);
  assert.equal(list.items.find((f) => f.id === id).userAgent, 'UA');

  messages.updateFeedback(db, id, { status: 'done', reply: '已修复' });
  list = messages.adminFeedback(db, params('status=done'));
  assert.equal(list.items.length, 1);
  assert.ok(list.items[0].handledAt);
  const mine = messages.myFeedback(db, 'user_old').items.find((f) => f.id === id);
  assert.equal(mine.reply, '已修复');
  assert.equal(mine.status, 'done');
  assert.equal(mine.userAgent, undefined);

  for (let i = 0; i < 8; i++)
    messages.submitFeedback(db, 'user_old', { kind: 'other', body: 'n' + i });
  assert.throws(
    () => messages.submitFeedback(db, 'user_old', { kind: 'other', body: 'over' }),
    (e) => e.status === 429,
  );
});

test('RISK-14 v35 升级不改既有反馈，禁止关联不存在的反馈', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'feedback-upgrade-')),
    file = join(dir, 'db.sqlite');
  let db = openDatabase(file);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec('DROP TABLE IF EXISTS feedback_reports;DELETE FROM schema_migrations WHERE version=36');
  db.prepare("INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'member')").run(
    'reader',
    '测试',
    '2020-01-01',
  );
  db.exec(
    "INSERT INTO feedback(id,user_id,kind,body,created_at) VALUES('old','reader','other','旧反馈','2020-01-01')",
  );
  db.close();
  db = openDatabase(file);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v, 36);
  assert.equal(messages.myFeedback(db, 'reader').items[0].kind, 'other');
  assert.equal(db.prepare('select count(*) n from feedback_reports').get().n, 0);
  assert.throws(
    () =>
      db.exec("insert into feedback_reports(feedback_id,revision_id) values('missing','missing')"),
    /FOREIGN KEY/,
  );
});
