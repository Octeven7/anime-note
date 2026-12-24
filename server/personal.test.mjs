import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import {
  annualStats,
  createNote,
  getNote,
  saveDraft,
  publishNote,
  mutateNote,
  noteHistory,
  listNotes,
  listCollections,
  publicImpressions,
  setCollection,
  setEpisode,
  progress,
  addRating,
  ratingHistory,
} from './personal.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';

function setup() {
  const db = openDatabase(':memory:');
  const sid = storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试动画' },
    episodes: [{ id: 10, sort: 1, type: 0, name: '第一集' }],
    characters: [],
    persons: [],
  });
  return { db, sid, eid: 'bgm-episode-10' };
}
const p = (query = '') => new URLSearchParams(query);

test('放送表快捷标记同时加入在看，续作按本季正篇计数并保留已有收藏', () => {
  const { db, sid, eid } = setup();
  try {
    assert.equal(setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: true }).collection, null);
    const sequel = storeBundle(db, {
      subject: { id: 2, type: 2, name: '连续编号的续作' },
      episodes: [
        ...Array.from({ length: 13 }, (_, i) => ({ id: 100 + i, sort: 15 + i, type: 0 })),
        { id: 120, sort: 1, type: 1 },
      ],
      characters: [],
      persons: [],
    });
    const mark = (watched) =>
      setEpisode(db, LOCAL_USER_ID, sequel, 'bgm-episode-108', { watched, addToWatching: true });
    assert.equal(mark(false).collection, null);
    assert.equal(mark(true).collection.status, 'doing');
    assert.equal(mark(true).history.length, 9);
    setEpisode(db, LOCAL_USER_ID, sequel, 'bgm-episode-120', { watched: true });
    const [item] = listCollections(db, LOCAL_USER_ID, p('status=doing')).items;
    assert.equal(item.watched, 9);
    assert.equal(item.totalEpisodes, 13);
    assert.equal(item.nextEpisode.sort, 24);
    setCollection(db, LOCAL_USER_ID, sequel, { status: 'hold' });
    assert.equal(mark(false).collection.status, 'hold');
    assert.equal(mark(true).collection.status, 'hold');
  } finally {
    db.close();
  }
});

test('笔记按番剧聚合后分页，数量排除空稿与删除记录，按最近记录排序', () => {
  const { db, sid, eid } = setup();
  try {
    const other = storeBundle(db, {
      subject: { id: 2, type: 2, name: '另一部动画' },
      episodes: [{ id: 20, sort: 1, type: 0, name: '第一集' }],
      characters: [],
      persons: [],
    });
    const first = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '第一条',
    });
    createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '第二条',
    });
    createNote(db, LOCAL_USER_ID, { subjectId: sid, episodeId: eid, scope: 'episode' });
    createNote(db, LOCAL_USER_ID, {
      subjectId: other,
      episodeId: 'bgm-episode-20',
      scope: 'episode',
      body: '另一部的笔记',
    });
    db.prepare('UPDATE notes SET updated_at=? WHERE id=?').run('2199-01-01T00:00:00Z', first.id);
    const query = p('view=subjects&scope=episode&limit=1');
    const page = listNotes(db, LOCAL_USER_ID, query);
    assert.equal(page.total, 2);
    assert.equal(page.items[0].id, sid);
    assert.equal(page.items[0].noteCount, 2);
    query.set('page', '2');
    assert.equal(listNotes(db, LOCAL_USER_ID, query).items[0].id, other);
    query.set('page', '1');
    query.set('q', '另一部');
    assert.equal(listNotes(db, LOCAL_USER_ID, query).items[0].id, other);
    db.prepare('UPDATE notes SET deleted_at=? WHERE subject_id=?').run(
      new Date().toISOString(),
      sid,
    );
    query.delete('q');
    assert.equal(listNotes(db, LOCAL_USER_ID, query).total, 1);
  } finally {
    db.close();
  }
});

test('有单集感受的草稿保存即联动已看，无内容不改进度，重复保存不重复事件', () => {
  const { db, sid, eid } = setup();
  try {
    for (const [id, sort] of [
      [11, 2],
      [12, 3],
    ])
      db.prepare('INSERT INTO episodes VALUES(?,?,?,?,?,?,?,?,?)').run(
        `bgm-episode-${id}`,
        sid,
        id,
        sort,
        0,
        '章节',
        '',
        null,
        '{}',
      );
    let note = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: 'bgm-episode-12',
      scope: 'episode',
    });
    assert.equal(progress(db, LOCAL_USER_ID, sid).episodes.length, 0);
    note = saveDraft(db, LOCAL_USER_ID, note.id, {
      expectedVersion: note.version,
      title: '演出细节',
      body: '一个长镜头',
      scenes: [
        { time: '1：02：03', text: '转场' },
        { time: '', text: '无时间也能记录' },
      ],
    });
    assert.equal(note.draft.scenes[0].time, '1:02:03');
    assert.equal(progress(db, LOCAL_USER_ID, sid).episodes.filter((ep) => ep.watched).length, 3);
    assert.equal(progress(db, LOCAL_USER_ID, sid).history.length, 3);
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: false });
    setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-12', { watched: false });
    note = saveDraft(db, LOCAL_USER_ID, note.id, {
      expectedVersion: note.version,
      title: '补充演出细节',
    });
    publishNote(db, LOCAL_USER_ID, note.id, { expectedVersion: note.version });
    let episodes = progress(db, LOCAL_USER_ID, sid).episodes;
    assert.equal(episodes.find((ep) => ep.episode_id === eid).watched, false);
    assert.equal(episodes.find((ep) => ep.episode_id === 'bgm-episode-12').watched, false);
    assert.equal(progress(db, LOCAL_USER_ID, sid).history.length, 3);
    episodes = setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-12', { watched: true }).episodes;
    assert.equal(episodes.find((ep) => ep.episode_id === eid).watched, false);
    assert.equal(episodes.find((ep) => ep.episode_id === 'bgm-episode-12').watched, true);
    assert.equal(listNotes(db, LOCAL_USER_ID, p('q=演出细节')).total, 1);
    const index = listNotes(db, LOCAL_USER_ID, p('view=index')).items[0];
    assert.equal(index.draft.title, '补充演出细节');
    assert.equal(index.draft.body, '');
    assert.equal(getNote(db, LOCAL_USER_ID, note.id).draft.body, '一个长镜头');
  } finally {
    db.close();
  }
});

test('独立打分不创建总评，文字保存不重复打分，旧总评快照和标题可备份恢复', () => {
  const { db, sid } = setup(),
    target = openDatabase(':memory:');
  try {
    addRating(db, LOCAL_USER_ID, sid, { score: 8 });
    assert.equal(listNotes(db, LOCAL_USER_ID, p()).total, 0);
    let note = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      scope: 'overall',
      title: '故事的余韵',
      body: '第一遍的感想',
    });
    note = publishNote(db, LOCAL_USER_ID, note.id, { expectedVersion: note.version });
    assert.equal(note.published.score, 8);
    addRating(db, LOCAL_USER_ID, sid, { score: 6 });
    note = saveDraft(db, LOCAL_USER_ID, note.id, {
      expectedVersion: note.version,
      body: '只修改文字',
    });
    note = publishNote(db, LOCAL_USER_ID, note.id, { expectedVersion: note.version });
    assert.equal(note.published.score, 8);
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).items.length, 2);
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).current.score, 6);
    addRating(db, LOCAL_USER_ID, sid, { score: 9 });
    note = publishNote(db, LOCAL_USER_ID, note.id, {
      expectedVersion: note.version,
      ratingSnapshot: 9,
    });
    assert.equal(note.published.score, 9);
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).items.length, 3);
    restorePersonal(target, exportPersonal(db, LOCAL_USER_ID));
    assert.equal(getNote(target, LOCAL_USER_ID, note.id).draft.title, '故事的余韵');
    assert.equal(noteHistory(target, LOCAL_USER_ID, note.id)[0].score, 9);
    const old = exportPersonal(db, LOCAL_USER_ID);
    old.version = 1;
    old.data.drafts.forEach((d) => delete d.title);
    old.data.revisions.forEach((r) => {
      delete r.title;
      delete r.score_snapshot;
    });
    const legacy = openDatabase(':memory:');
    try {
      restorePersonal(legacy, old);
      assert.equal(getNote(legacy, LOCAL_USER_ID, note.id).draft.title, '');
    } finally {
      legacy.close();
    }
  } finally {
    db.close();
    target.close();
  }
});

test('标记第N集时补齐此前同类章节，取消只影响本集，重复请求不重复记事件', () => {
  const { db, sid, eid } = setup();
  try {
    for (const [id, sort, type] of [
      [11, 2, 0],
      [12, 3, 0],
      [13, 4, 0],
      [14, 1, 1],
    ]) {
      db.prepare('INSERT INTO episodes VALUES(?,?,?,?,?,?,?,?,?)').run(
        `bgm-episode-${id}`,
        sid,
        id,
        sort,
        type,
        '章节',
        '',
        null,
        '{}',
      );
    }
    let result = setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-12', { watched: true });
    assert.deepEqual(
      result.episodes
        .filter((ep) => ep.watched)
        .map((ep) => ep.episode_id)
        .sort(),
      [eid, 'bgm-episode-11', 'bgm-episode-12'].sort(),
    );
    assert.equal(result.history.length, 3);
    assert.equal(
      setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-12', { watched: true }).history.length,
      3,
    );
    result = setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-11', { watched: false });
    assert.equal(result.episodes.find((ep) => ep.episode_id === 'bgm-episode-12').watched, true);
    assert.equal(result.episodes.find((ep) => ep.episode_id === eid).watched, true);
    setEpisode(db, LOCAL_USER_ID, sid, 'bgm-episode-14', { watched: true });
    assert.ok(
      !progress(db, LOCAL_USER_ID, sid).episodes.some((ep) => ep.episode_id === 'bgm-episode-13'),
    );
  } finally {
    db.close();
  }
});

test('所有笔记列表默认排除误触空草稿与空名场面，保留仅观感记录', () => {
  const { db, sid, eid } = setup();
  try {
    const target = { subjectId: sid, episodeId: eid, scope: 'episode' };
    createNote(db, LOCAL_USER_ID, target);
    createNote(db, LOCAL_USER_ID, {
      ...target,
      body: '  \n',
      isPublic: true,
      scenes: [{ time: '00:00', text: '  ' }],
    });
    createNote(db, LOCAL_USER_ID, { ...target, feeling: 'good' });
    assert.equal(listNotes(db, LOCAL_USER_ID, p()).total, 1);
    assert.equal(listNotes(db, LOCAL_USER_ID, p('meaningful=true')).total, 1);
    assert.equal(listNotes(db, LOCAL_USER_ID, p('meaningful=false')).total, 3);
  } finally {
    db.close();
  }
});

test('多次记录、幂等重试、空白草稿和按正文检索', () => {
  const { db, sid, eid } = setup();
  try {
    const input = {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      idempotencyKey: 'request-one',
    };
    const a = createNote(db, LOCAL_USER_ID, input);
    assert.equal(a.draft.isPublic, false);
    assert.equal(a.published, null);
    assert.equal(createNote(db, LOCAL_USER_ID, input).id, a.id);
    assert.throws(
      () => createNote(db, LOCAL_USER_ID, { ...input, body: 'different' }),
      (e) => e.status === 409,
    );
    assert.throws(() => publishNote(db, LOCAL_USER_ID, a.id, { expectedVersion: a.version }));
    const b = createNote(db, LOCAL_USER_ID, {
      ...input,
      idempotencyKey: 'request-two',
      body: '长镜头的演出',
      scenes: [{ time: '12:35', text: '很好的留白' }],
    });
    assert.notEqual(a.id, b.id);
    assert.equal(listNotes(db, LOCAL_USER_ID, p('q=留白')).total, 1);
    assert.equal(listNotes(db, LOCAL_USER_ID, p('q=长镜头')).total, 1);
    assert.throws(() => createNote(db, LOCAL_USER_ID, { ...input, body: null }));
    assert.throws(() => createNote(db, LOCAL_USER_ID, { ...input, userId: 'other' }));
  } finally {
    db.close();
  }
});
test('公开区只展示已发布版本，修改后须再次声明，剧透默认不返回正文', () => {
  const { db, sid, eid } = setup();
  try {
    let n = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '旧内容',
      isPublic: true,
    });
    assert.equal(publicImpressions(db, sid, p()).total, 0);
    assert.throws(
      () => publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version }),
      /剧透/,
    );
    n = publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, spoiler: false });
    assert.equal(publicImpressions(db, sid, p()).items[0].body, '旧内容');
    const staleVersion = n.version;
    n = saveDraft(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, body: '结局的秘密' });
    assert.equal(publicImpressions(db, sid, p()).items[0].body, '旧内容');
    assert.equal(n.draft.spoiler, null);
    assert.throws(
      () => saveDraft(db, LOCAL_USER_ID, n.id, { expectedVersion: staleVersion, body: '覆盖' }),
      (e) => e.status === 409,
    );
    assert.throws(
      () => publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version }),
      /剧透/,
    );
    n = publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, spoiler: true });
    const hidden = publicImpressions(db, sid, p()).items[0];
    assert.equal(hidden.hidden, true);
    assert.ok(!Object.hasOwn(hidden, 'body'));
    assert.ok(!Object.hasOwn(hidden, 'scenes'));
    assert.equal(publicImpressions(db, sid, p('includeSpoilers=true')).items[0].body, '结局的秘密');
    assert.equal(noteHistory(db, LOCAL_USER_ID, n.id).length, 2);
    assert.equal(noteHistory(db, LOCAL_USER_ID, n.id)[1].body, '旧内容');
    n = mutateNote(db, LOCAL_USER_ID, n.id, 'unpublish', { expectedVersion: n.version });
    assert.equal(publicImpressions(db, sid, p()).total, 0);
    assert.equal(n.draft.isPublic, false);
  } finally {
    db.close();
  }
});
test('删除可恢复、恢复默认私密，不能读取或改写其他用户笔记', () => {
  const { db, sid, eid } = setup();
  try {
    let n = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '感受',
      isPublic: true,
    });
    n = publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, spoiler: false });
    const deletion = mutateNote(db, LOCAL_USER_ID, n.id, 'delete', { expectedVersion: n.version });
    assert.throws(
      () => getNote(db, LOCAL_USER_ID, n.id),
      (e) => e.status === 404,
    );
    assert.equal(publicImpressions(db, sid, p()).total, 0);
    n = mutateNote(db, LOCAL_USER_ID, n.id, 'restore', { expectedVersion: deletion.version });
    assert.equal(n.draft.body, '感受');
    assert.equal(n.draft.isPublic, false);
    assert.equal(n.published, null);
    db.prepare("INSERT INTO users(id,display_name,created_at) VALUES('other','他人',?)").run(
      new Date().toISOString(),
    );
    db.prepare("UPDATE notes SET user_id='other' WHERE id=?").run(n.id);
    assert.throws(
      () => getNote(db, LOCAL_USER_ID, n.id),
      (e) => e.status === 404,
    );
    assert.throws(
      () => noteHistory(db, LOCAL_USER_ID, n.id),
      (e) => e.status === 404,
    );
    assert.throws(
      () => saveDraft(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, body: '入侵' }),
      (e) => e.status === 404,
    );
  } finally {
    db.close();
  }
});
test('收藏、跳集和重看事件独立，整体评分取最近一次且不依赖单集观感', () => {
  const { db, sid, eid } = setup();
  try {
    setCollection(db, LOCAL_USER_ID, sid, { status: 'doing' });
    assert.equal(progress(db, LOCAL_USER_ID, sid).collection.status, 'doing');
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: true });
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: true });
    assert.equal(progress(db, LOCAL_USER_ID, sid).history.length, 1);
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: false });
    assert.equal(progress(db, LOCAL_USER_ID, sid).history.length, 1);
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: true });
    assert.equal(progress(db, LOCAL_USER_ID, sid).history.length, 2);
    createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      feeling: 'masterpiece',
    });
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).current, null);
    addRating(db, LOCAL_USER_ID, sid, { score: 8 });
    addRating(db, LOCAL_USER_ID, sid, { score: 9 });
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).current.score, 9);
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).items.length, 2);
    createNote(db, LOCAL_USER_ID, { subjectId: sid, scope: 'overall', body: '完结后的感想' });
    assert.equal(ratingHistory(db, LOCAL_USER_ID, sid).current.score, 9);
    assert.throws(() => addRating(db, LOCAL_USER_ID, sid, { score: 10.5 }));
    assert.throws(() => setEpisode(db, LOCAL_USER_ID, sid, 'missing', { watched: true }));
    setCollection(db, LOCAL_USER_ID, sid, { status: null });
    assert.equal(progress(db, LOCAL_USER_ID, sid).collection, null);
    assert.equal(progress(db, LOCAL_USER_ID, sid).episodes.length, 1);
  } finally {
    db.close();
  }
});
test('年度观感按笔记创建时的北京时间归年，之后修改或重新发布不换年份', () => {
  const { db, sid, eid } = setup();
  try {
    const total = (year, options) =>
      annualStats(db, LOCAL_USER_ID, p('year=' + year), options).total;
    const note = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      feeling: 'masterpiece',
    });
    const move = (created, edited) =>
      db
        .prepare('UPDATE notes SET created_at=?,updated_at=? WHERE id=?')
        .run(created, edited, note.id);
    move('2026-05-01T00:00:00.000Z', '2027-01-03T00:00:00.000Z');
    assert.deepEqual([total(2026), total(2027)], [1, 0]);
    move('2026-12-31T15:59:59.999Z', '2026-12-31T15:59:59.999Z');
    assert.deepEqual([total(2026), total(2027)], [1, 0]);
    move('2026-12-31T16:00:00.000Z', '2026-12-31T16:00:00.000Z');
    assert.deepEqual([total(2026), total(2027)], [0, 1]);

    const saved = saveDraft(db, LOCAL_USER_ID, note.id, {
      body: '公开感想',
      feeling: 'masterpiece',
      scenes: [],
      isPublic: true,
      expectedVersion: note.version,
    });
    publishNote(db, LOCAL_USER_ID, note.id, { expectedVersion: saved.version, spoiler: false });
    move('2025-05-01T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
    assert.equal(total(2025, { publicOnly: true }), 1);
  } finally {
    db.close();
  }
});

test('备份可在空库恢复，引用重映射，预检无写入，恢复私密且可重复', () => {
  const { db, sid, eid } = setup(),
    target = openDatabase(':memory:');
  try {
    let n = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '备份内容',
      isPublic: true,
    });
    n = publishNote(db, LOCAL_USER_ID, n.id, { expectedVersion: n.version, spoiler: true });
    setEpisode(db, LOCAL_USER_ID, sid, eid, { watched: true });
    setCollection(db, LOCAL_USER_ID, sid, { status: 'doing' });
    addRating(db, LOCAL_USER_ID, sid, { score: 7 });
    addRating(db, LOCAL_USER_ID, sid, { score: 9 });
    const backup = JSON.parse(JSON.stringify(exportPersonal(db, LOCAL_USER_ID)));
    assert.equal(restorePersonal(target, backup, { dryRun: true }).dryRun, true);
    assert.equal(target.prepare('SELECT count(*) n FROM subjects').get().n, 0);
    restorePersonal(target, backup);
    const restored = getNote(target, LOCAL_USER_ID, n.id);
    assert.notEqual(restored.subjectId, sid);
    assert.equal(restored.draft.body, '备份内容');
    assert.equal(restored.draft.isPublic, false);
    assert.equal(restored.published, null);
    assert.equal(noteHistory(target, LOCAL_USER_ID, n.id).length, 1);
    assert.equal(publicImpressions(target, restored.subjectId, p()).total, 0);
    assert.equal(ratingHistory(target, LOCAL_USER_ID, restored.subjectId).current.score, 9);
    assert.equal(progress(target, LOCAL_USER_ID, restored.subjectId).history.length, 1);
    restorePersonal(target, backup);
    assert.equal(listNotes(target, LOCAL_USER_ID, p()).total, 1);
    const edited = saveDraft(target, LOCAL_USER_ID, n.id, {
      expectedVersion: restored.version,
      body: '恢复后修改',
    });
    assert.throws(
      () => restorePersonal(target, backup),
      (e) => e.status === 409,
    );
    assert.equal(getNote(target, LOCAL_USER_ID, n.id).draft.body, '恢复后修改');
    assert.equal(edited.version, restored.version + 1);
  } finally {
    db.close();
    target.close();
  }
});
test('恶意或损坏备份完全回滚、不覆盖其他用户数据', () => {
  const { db, sid, eid } = setup(),
    target = openDatabase(':memory:');
  try {
    const n = createNote(db, LOCAL_USER_ID, {
      subjectId: sid,
      episodeId: eid,
      scope: 'episode',
      body: '秘密',
    });
    const backup = JSON.parse(JSON.stringify(exportPersonal(db, LOCAL_USER_ID)));
    backup.data.drafts[0].scenes = 'not JSON';
    assert.throws(() => restorePersonal(target, backup));
    assert.equal(target.prepare('SELECT count(*) n FROM subjects').get().n, 0);
    const valid = exportPersonal(db, LOCAL_USER_ID);
    valid.data.notes[0].user_id = 'other';
    assert.throws(() => restorePersonal(target, valid));
    assert.equal(target.prepare('SELECT count(*) n FROM notes').get().n, 0);
    assert.equal(getNote(db, LOCAL_USER_ID, n.id).draft.body, '秘密');
  } finally {
    db.close();
    target.close();
  }
});
