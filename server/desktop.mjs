import { createHash, randomInt } from 'node:crypto';
import { ServiceError, object, LOCAL_USER_ID } from './personal.mjs';
import { importCompanion } from './companion.mjs';

const fail = (status, message) => {
  throw new ServiceError(status, message);
};
const digest = (token) => createHash('sha256').update(token).digest('hex');
export function desktopService(db, mode) {
  const pending = new Map();
  function approve(user, session, input) {
    object(input, ['pair', 'pin']);
    const row = pending.get(input.pair);
    if (!row || row.until < Date.now()) fail(400, '连接码已失效，请从客户端重新连接');
    if (row.pin !== input.pin) {
      if (++row.attempts >= 5) pending.delete(input.pair);
      fail(400, '连接码不正确，请查看客户端');
    }
    if (mode !== 'local' && !session) fail(401, '请重新登录');
    pending.delete(input.pair);
    db.prepare('DELETE FROM desktop_grants WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO desktop_grants VALUES(?,?,?,?)').run(
      input.pair,
      user,
      session,
      Date.now() + 30 * 86400000,
    );
    return { ok: true };
  }
  function request(action, auth, body) {
    if (!/^Bearer [a-f0-9]{64}$/.test(auth || '')) fail(401, '请连接客户端');
    const key = digest(auth.slice(7));
    const now = Date.now();
    for (const [k, v] of pending) if (v.until < now) pending.delete(k);
    if (action === 'disconnect') {
      pending.delete(key);
      db.prepare('DELETE FROM desktop_grants WHERE digest=?').run(key);
      return { ok: true };
    }
    const g = db
      .prepare(
        `SELECT g.user_id id,u.display_name name,g.session_id sid,s.expires_at expiry,s.revoked_at revoked,g.expires
 FROM desktop_grants g JOIN users u ON u.id=g.user_id LEFT JOIN auth_sessions s ON s.id=g.session_id AND s.user_id=g.user_id WHERE g.digest=?`,
      )
      .get(key);
    const valid =
      g &&
      g.expires > now &&
      (mode === 'local'
        ? g.id === LOCAL_USER_ID && !g.sid
        : g.sid && !g.revoked && g.expiry > new Date().toISOString());
    if (!valid) {
      if (action === 'start') {
        if (pending.size >= 512) fail(429, '连接繁忙，请稍后重试');
        db.prepare('DELETE FROM desktop_grants WHERE digest=?').run(key);
        const row = { pin: String(randomInt(100000, 1000000)), attempts: 0, until: now + 180000 };
        pending.set(key, row);
        return { pair: key, pin: row.pin };
      }
      if (action === 'state') return { connected: false, pending: pending.has(key) };
      fail(401, '授权已失效，请重新连接');
    }
    const account = mode === 'local' ? 'local' : g.id;
    if (action === 'state' || action === 'start') return { connected: true, account, name: g.name };
    if (body?.account !== account) fail(409, '请连接这批记录原来的账号');
    if (action === 'upload') {
      object(body, ['account', 'batch']);
      const n = importCompanion(
        db,
        g.id,
        body.batch,
        mode === 'invite'
          ? () =>
              db.prepare(
                "INSERT INTO operations(actor,action,status,at,method,route,items) VALUES(?,'陪看回传',200,?,'POST','/api/desktop/upload',?)",
              ).run(g.id, Date.now(), body.batch.rows.length)
          : undefined,
      );
      return { account, noteId: n.id, subjectId: n.subjectId, saved: !!n.published };
    }
    if (action !== 'status') fail(404, '未知操作');
    object(body, ['account', 'items']);
    if (!Array.isArray(body.items) || body.items.length > 5) fail(400, '批次数量无效');
    const lookup =
      db.prepare(`SELECT n.id noteId,n.subject_id subjectId,n.published_revision_id IS NOT NULL saved
 FROM idempotency_keys k JOIN notes n ON n.id=k.resource_id AND n.user_id=k.user_id
 JOIN companion_batches b ON b.note_id=n.id WHERE k.user_id=? AND k.key=? AND n.deleted_at IS NULL`);
    return {
      account,
      items: body.items.map((item) => {
        object(item, ['id', 'noteId']);
        if (!/^[a-f0-9-]{36}$/.test(item.id)) fail(400, '批次编号无效');
        const row = lookup.get(g.id, 'companion:' + item.id);
        return row && row.noteId === item.noteId
          ? { ...row, id: item.id, saved: !!row.saved }
          : { id: item.id, missing: true };
      }),
    };
  }
  return { request, approve };
}
