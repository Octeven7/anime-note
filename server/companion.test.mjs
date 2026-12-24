import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle, searchCompanionCatalog, upsertSubject } from './catalog.mjs';
import { LOCAL_USER_ID, createNote, saveDraft, publishNote } from './personal.mjs';
import { importCompanion, companionImages } from './companion.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('陪看草稿和截图按账号保存，重试去重，备份可恢复，编辑不推进进度', () => {
  const db = openDatabase(':memory:'),
    restored = openDatabase(':memory:');
  try {
    const subjectId = storeBundle(db, {
      subject: { id: 1, type: 2, name: '动画' },
      episodes: [{ id: 2, sort: 1, type: 0 }],
      characters: [],
      persons: [],
    });
    const image = 'data:image/jpeg;base64,/9j/2Q==';
    const input = {
      id: crypto.randomUUID(),
      subjectId,
      episodeId: 'bgm-episode-2',
      rows: [{ seconds: 755, text: '', image }],
    };
    const note = importCompanion(db, LOCAL_USER_ID, input);
    assert.equal(note.companion, true);
    assert.equal(note.draft.scenes[0].time, '12:35');
    assert.equal(importCompanion(db, LOCAL_USER_ID, input).id, note.id);
    assert.throws(() => companionImages(db, 'other', note.id));
    const updated = saveDraft(db, LOCAL_USER_ID, note.id, {
      expectedVersion: 1,
      body: '回看',
      scenes: [{ ...note.draft.scenes[0], time: '12:40', text: '改了时间' }],
    });
    assert.equal(
      companionImages(db, LOCAL_USER_ID, note.id)[0].sceneId,
      updated.draft.scenes[0].sceneId,
    );
    assert.equal(db.prepare('SELECT count(*) AS n FROM episode_progress').get().n, 0);
    publishNote(db, LOCAL_USER_ID, note.id, { expectedVersion: updated.version });
    assert.equal(db.prepare('SELECT watched FROM episode_progress').get().watched, 1);
    const backup = exportPersonal(db, LOCAL_USER_ID);
    restorePersonal(restored, backup, { userId: LOCAL_USER_ID });
    const remapped = restored.prepare('SELECT id FROM subjects WHERE bangumi_id=1').get().id;
    assert.notEqual(remapped, subjectId);
    const retry = { ...input, subjectId: remapped };
    const replayed = importCompanion(restored, LOCAL_USER_ID, retry);
    assert.equal(replayed.id, note.id);
    assert.equal(importCompanion(restored, LOCAL_USER_ID, input).id, note.id);
    assert.equal(replayed.draft.scenes[0].time, '12:40');
    assert.deepEqual(companionImages(restored, LOCAL_USER_ID, note.id), [
      {
        time: '12:35',
        image,
        sceneId: replayed.draft.scenes[0].sceneId,
      },
    ]);
    assert.throws(
      () =>
        importCompanion(restored, LOCAL_USER_ID, {
          ...retry,
          rows: [{ ...retry.rows[0], text: '另一条' }],
        }),
      { status: 409 },
    );
    assert.throws(
      () =>
        importCompanion(restored, LOCAL_USER_ID, {
          ...retry,
          rows: [{ ...retry.rows[0], image: 'data:image/jpeg;base64,/9j/2g==' }],
        }),
      /其他截图/,
    );
    assert.equal(restored.prepare('SELECT count(*) AS n FROM notes').get().n, 1);

    const restoredAgain = openDatabase(':memory:');
    try {
      restorePersonal(restoredAgain, exportPersonal(restored, LOCAL_USER_ID));
      const subjectId = restoredAgain
        .prepare('SELECT id FROM subjects WHERE bangumi_id=1')
        .get().id;
      assert.equal(
        importCompanion(restoredAgain, LOCAL_USER_ID, { ...input, subjectId }).id,
        note.id,
      );
    } finally {
      restoredAgain.close();
    }

    const legacy = openDatabase(':memory:');
    try {
      delete backup.data.companionKeys;
      restorePersonal(legacy, backup);
      const subjectId = legacy.prepare('SELECT id FROM subjects WHERE bangumi_id=1').get().id;
      assert.equal(importCompanion(legacy, LOCAL_USER_ID, input).id, note.id);
      assert.equal(importCompanion(legacy, LOCAL_USER_ID, { ...input, subjectId }).id, note.id);
      restorePersonal(legacy, backup);
      assert.equal(legacy.prepare('SELECT count(*) AS n FROM notes').get().n, 1);
    } finally {
      legacy.close();
    }
  } finally {
    db.close();
    restored.close();
  }
});

test('0.1.0 的同步摘要恢复后仍支持没有 sceneId 的原批次', () => {
  const db = openDatabase(':memory:'),
    restored = openDatabase(':memory:');
  try {
    const subjectId = storeBundle(db, {
      subject: { id: 1, type: 2, name: '动画' },
      episodes: [{ id: 2, sort: 1, type: 0 }],
      characters: [],
      persons: [],
    });
    const input = {
      id: crypto.randomUUID(),
      episodeId: 'bgm-episode-2',
      rows: [{ seconds: 4, text: '旧批次', image: 'data:image/jpeg;base64,/9j/2Q==' }],
    };
    const note = createNote(
      db,
      LOCAL_USER_ID,
      {
        scope: 'episode',
        subjectId,
        episodeId: input.episodeId,
        visibility: 'private',
        idempotencyKey: 'companion:' + input.id,
        scenes: [{ time: '00:04', text: '旧批次' }],
      },
      { updateProgress: false },
    );
    db.prepare('INSERT INTO companion_batches VALUES(?,?)').run(
      note.id,
      JSON.stringify([{ time: '00:04', image: input.rows[0].image }]),
    );
    restorePersonal(restored, exportPersonal(db, LOCAL_USER_ID));
    const remapped = restored.prepare('SELECT id FROM subjects WHERE bangumi_id=1').get().id;
    const retry = importCompanion(restored, LOCAL_USER_ID, { ...input, subjectId: remapped });
    assert.equal(retry.id, note.id);
    assert.equal(
      companionImages(restored, LOCAL_USER_ID, retry.id)[0].sceneId,
      retry.draft.scenes[0].sceneId,
    );
    assert.deepEqual(
      companionImages(restored, LOCAL_USER_ID, retry.id, { currentScenesOnly: true }),
      [{ time: '00:04', image: input.rows[0].image, sceneId: retry.draft.scenes[0].sceneId }],
    );
  } finally {
    db.close();
    restored.close();
  }
});
test('保留数字番名，识别全角季集与标记，单独集号不推断季', () => {
  const parse = vm.runInNewContext(
    readFileSync(new URL('../companion/parser.js', import.meta.url), 'utf8') + ';parseTitle',
  );
  const sample = parse('【2026年10月新番】《86》Ｓ０２Ｅ０３｜４Ｋ');
  assert.equal(sample.title, '86');
  assert.equal(sample.season, '02');
  assert.equal(sample.episode, '03');
  assert.equal(parse('某番 第25话').season, '');
  const collection = parse('【冰之城墙  】全14集 超清中字(未删减版)');
  assert.equal(collection.title, '冰之城墙');
  assert.equal(collection.total, 14);
  assert.equal(collection.episode, '');
  const noisy = parse('【4K超高清】全12话「我是受心上人所托来做恋爱迷情药的魔女」未删减版 周更');
  assert.equal(noisy.title, '我是受心上人所托来做恋爱迷情药的魔女');
  assert.equal(noisy.total, 12);
  assert.equal(noisy.episode, '');
  const alternate = parse('『第10话 被放逐流放的开挂作弊赋予魔术师享受讴歌随心所欲的第二人生』');
  assert.equal(alternate.episode, '10');
  assert.equal(alternate.title, '被放逐流放的开挂作弊赋予魔术师享受讴歌随心所欲的第二人生');
  assert.equal(parse('【冰之城墙 第1-2季】共28集 超清中字').title, '冰之城墙');
  assert.equal(parse('【4K修复】冰之城墙 全两季 共26话').title, '冰之城墙');
  assert.equal(
    parse('【官方英配/720P】某科学的超电磁炮 第一季/A Certain Scientific Railgun S1').title,
    '某科学的超电磁炮',
  );
  const episodeTail = parse('【迷宫饭】第12集 法琳复活！玛露希尔趁洗澡给法琳来检查身体！');
  assert.equal(episodeTail.title, '迷宫饭');
  assert.equal(episodeTail.episode, '12');
  const hyphen = parse('4K超清【葬送的-芙-莉-莲 第二季】全10话 超清中字');
  assert.equal(hyphen.title, '葬送的芙莉莲');
  assert.equal(hyphen.total, 10);
  assert.equal(hyphen.season, '2');
  const fullwidth = parse('【我推の孩子 第三季】全11话 简中');
  assert.equal(fullwidth.title, '我推的孩子');
  assert.equal(fullwidth.season, '3');
  assert.equal(parse('【官方预告】TV动画《冰之城墙》第11话「转回」WEB预告').kind, 'trailer');
  assert.equal(
    parse('有声小说《被放逐的作弊赋予魔术师享受随心所欲的第二人生。》第1-2卷').kind,
    'audiobook',
  );
  assert.equal(parse('【合集】某科学的超电磁炮 第一季【华娱卫视国语】').title, '某科学的超电磁炮');
});

test('B 站合集以当前列表项为准，换季换 P 后更新记录身份', async () => {
  const files = ['parser.js', 'capture.js'].map((file) =>
    readFileSync(new URL('../companion/' + file, import.meta.url), 'utf8'),
  );
  let selected = '14',
    part = 'cid-14',
    inspect;
  const notifications = [];
  const video = {
    videoWidth: 720,
    paused: true,
    currentSrc: 'blob:test',
    getBoundingClientRect: () => ({ width: 720 }),
  };
  vm.runInNewContext(files.join('\n'), {
    document: {
      querySelectorAll: (selector) => (selector === 'video' ? [video] : []),
      querySelector: (selector) =>
        selector === 'h1'
          ? { textContent: '【冰之城墙 第1-2季】全28集' }
          : selector === '.video-pod__item.active'
            ? { dataset: { key: part }, querySelector: () => ({ textContent: selected }) }
            : null,
      addEventListener() {},
    },
    chrome: {
      runtime: {
        sendMessage: async ({ type }) => notifications.push(type),
        onMessage: {
          addListener: (fn) => {
            inspect = fn;
          },
        },
      },
    },
    location: new URL('https://www.bilibili.com/zh-Hans/video/BVexample?p=14'),
    URLSearchParams,
    TextEncoder,
    crypto,
  });
  const read = () => new Promise((resolve) => inspect({ type: 'inspect' }, null, resolve));
  const first = await read();
  assert.deepEqual(notifications, ['playing']);
  assert.equal(first.parsed.episode, '14');
  assert.equal(first.parsed.total, 28);
  selected = '第二季1';
  part = 'cid-15';
  const next = await read();
  assert.equal(next.parsed.episode, '1');
  assert.equal(next.parsed.season, '2');
  assert.notEqual(first.parsed.key, next.parsed.key);
  assert.notEqual(first.playback, next.playback);
});

test('陪看选择跟随当前播放，回首页保留批次，失效手记链接按账号移除', async () => {
  function storage() {
    const values = new Map();
    return {
      get: async (key) => (key === null ? Object.fromEntries(values) : { [key]: values.get(key) }),
      set: async (obj) =>
        Object.entries(obj).forEach(([key, value]) => values.set(key, structuredClone(value))),
      remove: async (key) => values.delete(key),
      setAccessLevel: async () => {},
    };
  }
  const local = storage(),
    session = storage();
  const tab = { id: 12, url: 'https://example.com/watch' };
  const opened = [];
  let playback = 'first';
  const chrome = {
    storage: { local, session },
    runtime: {
      getURL: (path) => 'chrome-extension://test/' + path,
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
    },
    tabs: {
      onUpdated: { addListener() {} },
      query: async () => [tab],
      sendMessage: async () => ({ playback, parsed: { key: 'fixture/current-part' } }),
      create: async (options) => opened.push(options.url),
    },
    commands: { onCommand: { addListener() {} } },
    permissions: { contains: async () => true },
    action: { setBadgeText: async () => {} },
  };
  const run = vm.runInNewContext(
    readFileSync(new URL('../companion/worker.js', import.meta.url), 'utf8') + ';run',
    { chrome, crypto, TextEncoder, URL },
  );
  const popup = { url: 'chrome-extension://test/popup.html?fixture=1#home' };
  const id = crypto.randomUUID(),
    subjectId = 'subject_abc',
    episodeId = 'bgm-episode-12';
  const binding = { subjectId, episodeId, title: '测试番', episodeLabel: '第 12 话' };
  const source = { tab, url: tab.url, frameId: 0 };
  const priorId = crypto.randomUUID();
  await run(
    {
      type: 'add',
      id: priorId,
      playback,
      meta: { title: '当前视频' },
      row: { id: 'before-selection', seconds: 12, text: '' },
    },
    source,
  );
  const site = 'https://dangonote.com';
  await local.set({ site: 'http://127.0.0.1:5173' });
  const legacy = { tab: tab.id, site, rows: [{ id: 'legacy', seconds: 0, text: '' }] };
  await local.set({
    'batch:old-current': { ...legacy, meta: { key: 'fixture/current-part' } },
    'batch:other-part': { ...legacy, meta: { key: 'fixture/other-part' } },
    'batch:other-tab': { ...legacy, tab: 99, meta: { key: 'fixture/current-part' } },
  });
  await run({ type: 'currentBinding', binding }, popup);
  assert.equal(
    (await local.get('batch:' + priorId))['batch:' + priorId].binding.episodeId,
    episodeId,
  );
  const batches = await local.get(null);
  assert.equal(batches['batch:old-current'].binding.episodeId, episodeId);
  assert.equal(batches['batch:other-part'].binding, undefined);
  assert.equal(batches['batch:other-tab'].binding, undefined);
  await run({ type: 'deleteBatch', id: 'old-current' }, popup);
  assert.equal((await local.get('batch:old-current'))['batch:old-current'], undefined);
  assert.ok((await local.get('batch:other-part'))['batch:other-part']);
  await local.set({ 'batch:old-current': legacy });
  local.QUOTA_BYTES = 100000;
  local.getBytesInUse = async () => 99999;
  const fifth = await run(
    { type: 'add', id, playback, meta: { title: '测试番' }, row: { id: 'one', image: 'frame' } },
    source,
  );
  assert.equal(fifth.limit, 'reached');
  assert.equal(fifth.imageDropped, true);
  assert.equal((await local.get('batch:' + id))['batch:' + id].rows[0].image, '');
  assert.equal(
    (await run({ type: 'add', id, playback, row: { id: 'blocked' } }, source)).limit,
    'blocked',
  );
  assert.equal(
    (
      await run(
        { type: 'add', id: crypto.randomUUID(), playback, row: { id: 'blocked-new' } },
        source,
      )
    ).limit,
    'blocked',
  );
  assert.equal((await run({ type: 'pageState' }, popup)).chosen.episodeId, episodeId);
  await run({ type: 'currentBinding', binding: null }, popup);
  assert.equal((await run({ type: 'pageState' }, popup)).chosen, null);
  assert.equal((await local.get('batch:' + id))['batch:' + id].rows.length, 1);
  await run({ type: 'deleteBatch', id }, popup);
  assert.equal((await local.get('batch:' + id))['batch:' + id], undefined);
  await run({ type: 'currentBinding', binding }, popup);
  playback = 'second';
  assert.equal((await run({ type: 'pageState' }, popup)).chosen, null);
  const next = crypto.randomUUID();
  await run(
    { type: 'add', id: next, playback, meta: { title: '下一部' }, row: { id: 'two' } },
    source,
  );
  assert.equal((await local.get('batch:' + next))['batch:' + next].binding, undefined);
  const key = 'batch:' + priorId;
  const importer = {
    tab,
    url: site + '/#/subject/' + subjectId + '?watchBatch=' + priorId,
    frameId: 0,
  };
  const ack = {
    type: 'ack',
    id: priorId,
    noteId: 'note_123',
    subjectId: 'subject_def',
    account: 'owner',
  };
  await run({ type: 'open', id: priorId }, popup);
  const readBatch = { type: 'read', id: priorId, account: 'owner' };
  assert.equal((await run(readBatch, importer)).batch.binding.account, 'owner');
  await assert.rejects(run({ ...readBatch, account: 'other' }, importer), /账号/);
  await assert.rejects(run({ ...ack, account: 'other', saved: true }, importer), /账号/);
  assert.ok((await local.get(key))[key]);
  await run(ack, importer);
  await assert.rejects(run({ ...ack, noteId: 'note_456', saved: true }, importer), /手记/);
  assert.equal((await local.get(key))[key].rows.length, 1);
  await run({ type: 'open', id: priorId }, popup);
  assert.equal(opened.at(-1), site + '/#/subject/subject_def?note=note_123');
  const saved = { type: 'noteSaved', noteId: 'note_123', account: 'owner' };
  await run({ ...saved, account: 'other' }, importer);
  assert.ok((await local.get(key))[key]);
  await run(saved, importer);
  await run(saved, importer);
  assert.equal((await local.get(key))[key], undefined);
  assert.ok((await local.get('batch:' + next))['batch:' + next]);
  await local.set({
    ['batch:' + id]: {
      ...legacy,
      site: 'http://127.0.0.1:5173',
      binding: { subjectId: 'subject_old', episodeId },
    },
  });
  await run({ type: 'choose', id, subjectId, episodeId }, popup);
  assert.equal(opened.at(-1), site + '/#/subject/' + subjectId + '?watchBatch=' + id);
  assert.equal((await local.get('batch:' + id))['batch:' + id].rows.length, 1);
  const url = 'https://dangonote.com/#/subject/subject_abc?note=note_123';
  await local.set({ recent: { url, account: 'owner' } });
  await run(
    { type: 'noteMissing', noteId: 'note_123', account: 'other' },
    { tab, url, frameId: 0 },
  );
  assert.ok((await local.get('recent')).recent);
  await run(
    { type: 'noteMissing', noteId: 'note_123', account: 'owner' },
    { tab, url, frameId: 0 },
  );
  assert.equal((await local.get('recent')).recent, undefined);
});

test('陪看候选可用有辨识度的译名片段找作品', () => {
  const db = openDatabase(':memory:');
  try {
    const id = upsertSubject(db, {
      id: 10,
      type: 2,
      name: '原名',
      name_cn: '被放逐的作弊赋予魔术师享受随心所欲的第二人生。',
    });
    upsertSubject(db, { id: 11, type: 2, name: '另一部番', name_cn: '另一个人的第二人生' });
    const result = searchCompanionCatalog(
      db,
      new URLSearchParams({ q: '被放逐流放的开挂作弊赋予魔术师享受讴歌随心所欲的第二人生' }),
    );
    assert.equal(result.items[0]?.id, id);
    assert.equal(result.items.length, 1);
  } finally {
    db.close();
  }
});

test('a slow catalog request can be cancelled while the popup remains responsive', async () => {
  let listener, started;
  const fetching = new Promise((resolve) => {
    started = resolve;
  });
  const chrome = {
    storage: { local: { get: async () => ({}), setAccessLevel: async () => {} } },
    tabs: { onUpdated: { addListener() {} }, query: async () => [] },
    runtime: {
      getURL: (path) => 'chrome-extension://test/' + path,
      onInstalled: { addListener() {} },
      onMessage: {
        addListener: (fn) => {
          listener = fn;
        },
      },
    },
    commands: { onCommand: { addListener() {} } },
  };
  vm.runInNewContext(readFileSync(new URL('../companion/worker.js', import.meta.url), 'utf8'), {
    chrome,
    URL,
    AbortSignal,
    AbortController,
    fetch: async (url, { signal }) => {
      started();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
  });
  const send = (msg) =>
    new Promise((resolve) => listener(msg, { url: chrome.runtime.getURL('popup.html') }, resolve));
  const catalog = send({ type: 'catalog', requestId: 'test', query: 'cl' });
  await fetching;
  assert.equal((await send({ type: 'pageState' })).ok, true);
  assert.equal((await send({ type: 'cancelCatalog', requestId: 'test' })).ok, true);
  assert.ok((await catalog).error);
});
