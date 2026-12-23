import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { desktopService } from './desktop.mjs';
import { createAuthService, issueInvite } from './auth.mjs';
import { loadRuntimeConfig } from './config.mjs';
import { storeBundle } from './catalog.mjs';
import { publishNote } from './personal.mjs';
import { companionImages } from './companion.mjs';

test('客户端授权与登录会话绑定，重启重试不重复，保存回执严格匹配账号、批次与手记', async () => {
  const db = openDatabase(':memory:');
  try {
    const auth = createAuthService(db, {
      config: loadRuntimeConfig({ APP_MODE: 'invite', APP_ORIGIN: 'https://notes.example.com' }),
    });
    const password = 'test password with spaces';
    const login = await auth.redeem(
      {
        username: 'qa_040',
        displayName: 'QA',
        inviteCode: issueInvite(db).code,
        password,
        confirmPassword: password,
      },
      null,
    );
    const account = login.user.id,
      session = auth.sessionRecord(login.token).sessionId;
    let svc = desktopService(db, 'invite');
    const call = (action, body = {}) => svc.request(action, 'Bearer ' + 'f'.repeat(64), body);
    const pin = call('start');
    assert.throws(() => svc.approve(account, session, { ...pin, pin: '000000' }));
    assert.throws(() => call('upload'));
    svc.approve(account, session, pin);
    assert.throws(() => svc.approve(account, session, pin));
    assert.equal(call('state').account, account);
    const subjectId = storeBundle(db, {
      subject: { id: 1, type: 2, name: '动画' },
      episodes: [{ id: 2, sort: 1, type: 0 }],
      characters: [],
      persons: [],
    });
    const id = crypto.randomUUID(),
      image = 'data:image/jpeg;base64,/9j/2Q==';
    const batch = {
      subjectId,
      episodeId: 'bgm-episode-2',
      id,
      rows: [{ id: crypto.randomUUID(), seconds: 4, text: '画面一', image }],
    };
    assert.throws(() => call('upload', { account: 'local', batch }));
    const first = call('upload', { account, batch });
    assert.equal(first.saved, false);
    svc = desktopService(db, 'invite');
    assert.deepEqual(call('upload', { account, batch }), first);
    const metrics = db
      .prepare(
        'SELECT count(*) batches, sum(items) scenes FROM operations WHERE items IS NOT NULL AND actor=?',
      )
      .get(account);
    assert.equal(metrics.batches, 1, '设备首次导入计一次，重试不重复计数');
    assert.equal(metrics.scenes, 1);
    const { noteId } = first;
    assert.equal(companionImages(db, account, noteId)[0].image, image);
    const items = [
      { id, noteId },
      { id, noteId: 'other' },
      { id: crypto.randomUUID(), noteId },
    ];
    const status = () => call('status', { account, items }).items;
    assert.equal(status()[0].saved, false);
    publishNote(db, account, noteId, { expectedVersion: 1 });
    assert.deepEqual(
      status().map((x) => x.saved),
      [true, undefined, undefined],
    );
    assert.equal(call('upload', { account, batch }).saved, true);
    db.prepare('UPDATE notes SET deleted_at=? WHERE id=?').run(new Date().toISOString(), noteId);
    assert.equal(status()[0].missing, true);
    db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE id=?').run(
      new Date().toISOString(),
      session,
    );
    assert.equal(call('state').connected, false);
    assert.throws(status);
  } finally {
    db.close();
  }
});
