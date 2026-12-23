import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, transaction } from './database.mjs';
import {
  upsertSubject,
  rebuildSubjectIndex,
  searchCatalog,
  searchCompanionCatalog,
  storeBundle,
  getSubject,
  listCatalogTags,
} from './catalog.mjs';
const raw = (id = 1) => ({
  id,
  type: 2,
  name: '葬送のフリーレン',
  name_cn: '葬送的芙莉莲',
  date: '2023-09-29',
  rating: { score: 9.1, total: 500 },
  infobox: [{ key: '别名', value: [{ v: 'Frieren' }] }],
  tags: [{ name: '奇幻' }, { name: '冒险' }],
});
test('详情优先使用明确总话数，未知值回退到归档，不以章节条数推算', () => {
  const db = openDatabase(':memory:');
  try {
    const id = upsertSubject(db, { ...raw(), infobox: [{ key: '话数', value: '*' }] });
    assert.equal(getSubject(db, id).totalEpisodes, null);
    db.prepare('INSERT INTO archive_infoboxes VALUES (?,?)').run(
      id,
      JSON.stringify([{ key: '话数', value: '12' }]),
    );
    assert.equal(getSubject(db, id).totalEpisodes, 12);
    upsertSubject(db, { ...raw(), infobox: [{ key: '话数', value: '13 话' }] });
    assert.equal(getSubject(db, id).totalEpisodes, 13);
    assert.equal(getSubject(db, id).episodes.length, 0);
  } finally {
    db.close();
  }
});
const search = (db, query) => {
  const params = new URLSearchParams(query);
  if (!params.has('minVotes')) params.set('minVotes', '0');
  return searchCatalog(db, params);
};

test('多个季度使用同一分页，热门标签与联想仅统计公开目录', () => {
  const db = openDatabase(':memory:');
  try {
    for (const [id, date] of [
      [1, '2024-01-01'],
      [2, '2024-04-01'],
      [3, '2024-09-30'],
      [4, '2024-10-01'],
      [5, '2025-01-01'],
    ]) {
      const subject = raw(id);
      if (id === 5) subject.tags.push({ name: '限制条目专用标签' });
      upsertSubject(db, { ...subject, date, nsfw: id === 5 });
    }
    const first = search(db, 'year=2024&quarter=1&quarter=3&sort=date&limit=1');
    const second = search(db, 'year=2024&quarter=1&quarter=3&sort=date&limit=1&page=2');
    assert.equal(first.total, 2);
    assert.equal(first.items[0].bangumi_id, 3);
    assert.equal(second.items[0].bangumi_id, 1);
    assert.equal(search(db, 'year=2024&quarter=1&quarter=2&quarter=3&quarter=4').total, 4);
    assert.throws(() => search(db, 'year=2024&quarter=1&quarter=5'));
    assert.throws(() => search(db, 'quarter=1&quarter=3'));
    assert.deepEqual(
      listCatalogTags(db, new URLSearchParams('q=奇')).items.map((row) => ({ ...row })),
      [{ tag: '奇幻', count: 4 }],
    );
    assert.deepEqual(
      listCatalogTags(db, new URLSearchParams()).items.map((row) => ({ ...row })),
      [
        { tag: '冒险', count: 4 },
        { tag: '奇幻', count: 4 },
      ],
    );
    assert.equal(listCatalogTags(db, new URLSearchParams('limit=1')).items.length, 1);
    const one = db.prepare('SELECT id FROM subjects WHERE bangumi_id=1').get().id;
    db.prepare("INSERT INTO characters VALUES('c',1,'角色','{}')").run();
    db.prepare("INSERT INTO persons VALUES('p',1,'山田花子','{}')").run();
    db.prepare("INSERT INTO character_voices VALUES(?, 'c', 'p')").run(one);
    assert.equal(search(db, 'voice=花子&year=2024&quarter=1').items[0].id, one);
    assert.equal(search(db, 'voice=%25').total, 0);
  } finally {
    db.close();
  }
});

test('评分闭区间包含两端，接受一位小数，拒绝倒置范围与无效精度', () => {
  const db = openDatabase(':memory:');
  try {
    for (const [index, score] of [7.4, 7.5, 8, 8.1].entries())
      upsertSubject(db, { ...raw(index + 1), rating: { score, total: 100 } });
    assert.equal(search(db, 'minScore=7.5&maxScore=8.0').total, 2);
    assert.equal(search(db, 'minScore=8&maxScore=8').total, 1);
    assert.equal(search(db, 'maxScore=7.5').total, 2);
    for (const query of [
      'minScore=8&maxScore=7',
      'maxScore=10.1',
      'minScore=7.55',
      'maxScore=-1',
      'maxScore=abc',
    ])
      assert.throws(() => search(db, query));
  } finally {
    db.close();
  }
});

test('数据库迁移可重复打开，存储能在服务重启后恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anime-db-'));
  try {
    let db = openDatabase(join(dir, 'test.sqlite'));
    const id = transaction(db, () =>
      upsertSubject(db, {
        ...raw(),
        name: 'CLANNAD 〜AFTER STORY〜',
      }),
    );
    const overlord = upsertSubject(db, { id: 112146, type: 2, name: 'OVERLORD' });
    db.exec(`
      DROP TABLE subject_title_search;
      DROP TABLE subject_title_keys;
      DROP TRIGGER clear_disabled_watched;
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
      DROP TRIGGER cancel_bangumi_writes;
      DROP TABLE restore_sync;
      DROP TABLE IF EXISTS feedback_reports; DROP TABLE search_term_works; DROP TABLE search_terms; DROP TABLE desktop_grants; DROP TABLE handbook_versions; DROP TABLE series_feedback; DROP TABLE viewing_steps; DROP TABLE viewing_guides;
      DROP VIEW archive_series; DROP TABLE series_overrides; DROP TABLE series_links; DROP TABLE removed_releases;
      DROP TABLE announcement_reads;
      DROP TABLE announcements;
      DROP TABLE feedback;
      DROP TRIGGER active_login;
      DROP TABLE activity;
      DROP TABLE operations;
      DROP TABLE hidden_replies;
      DROP TABLE avatars;
      DROP TABLE bangumi_writes;
      DROP TRIGGER clear_disabled_collection;
      DROP TABLE bangumi_collection_jobs;
      ALTER TABLE bangumi_connections DROP COLUMN sync_collection;
      DELETE FROM schema_migrations WHERE version>=18;
    `);
    db.close();
    db = openDatabase(join(dir, 'test.sqlite'));
    assert.equal(getSubject(db, id).name_cn, '葬送的芙莉莲');
    assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get().n, 36);
    assert.equal(search(db, 'q=CLANNAD+AFTER+STORY').items[0].id, id);
    assert.equal(search(db, 'q=FRIEREN').items[0].id, id);
    assert.equal(search(db, 'q=骨王').items[0].id, overlord);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('找番和陪看按匹配档位与跳字跨度排序，保持筛选和分页语义', () => {
  const db = openDatabase(':memory:');
  try {
    const put = (id, name, extra) =>
      upsertSubject(db, {
        id,
        type: 2,
        name,
        date: '2008-10-02',
        ...extra,
      });
    put(51, 'CLANNAD -クラナド-', { name_cn: 'CLANNAD', rating: { score: 8, total: 500 } });
    put(876, 'CLANNAD 〜AFTER STORY〜', { rating: { score: 9, total: 600 } });
    put(37874, 'CLANNAD 〜AFTER STORY〜もうひとつの世界 杏編', {
      name_cn: 'CLANNAD ～AFTER STORY～另一个世界 杏篇',
      rating: { score: 10, total: 200 },
    });
    put(2, 'Classroom', { date: '2026-01-01', rating: { score: 8, total: 300 } });
    put(3, 'The Clock', { rating: { score: 10, total: 5000 } });
    put(4, 'The Eclipse', { rating: { score: 10, total: 6000 } });
    put(5, '小狗', { tags: ['cl'], rating: { score: 10, total: 7000 } });
    put(386809, '【推しの子】', { name_cn: '【我推的孩子】', rating: { score: 9, total: 500 } });
    put(443428, '【推しの子】第2期', { name_cn: '【我推的孩子】第二季' });
    put(2585, 'とある科学の超電磁砲', { name_cn: '某科学的超电磁炮' });
    put(6, '推甲乙丙子');
    put(7, '推之一', { name_cn: '子之一' });
    put(8, '推子的花絮', { nsfw: true });
    put(9, '某作品', { tags: ['超电磁炮'] });
    put(504554, 'Samac', { name_cn: '孤独', rating: { score: 6, total: 2 } });
    put(328609, '孤独摇滚！', { rating: { score: 8, total: 41790 } });
    put(524707, '我们不可能成为恋人！绝对不行。', { rating: { score: 7, total: 300 } });
    put(587454, '我们不可能成为恋人！绝对不行。 再次闪耀！', { rating: { score: 7, total: 200 } });
    put(10, '恋人以上绝对不行', { rating: { score: 10, total: 400 } });
    put(69496, '白色相簿2', { rating: { score: 7, total: 800 } });
    put(161610, '精灵宝可梦 黑2·白2 特别宣传动画', { rating: { score: 9, total: 77 } });
    const ids = (result) => result.items.map(({ bangumi_id }) => bangumi_id);
    const query = (q, extra = {}) => new URLSearchParams({ q, minVotes: '0', ...extra });
    for (const find of [searchCatalog, searchCompanionCatalog]) {
      assert.deepEqual(ids(find(db, query('推子'))), [386809, 443428, 6]);
      assert.deepEqual(ids(find(db, query('超炮'))), [2585]);
      const short = ids(find(db, query('cl')));
      assert.deepEqual(short.slice(0, 2), [876, 51]);
      assert.ok(short.indexOf(3) < short.indexOf(4));
      assert.equal(short.at(-1), 5);
      assert.deepEqual(ids(find(db, query('clas'))), [2, 876, 37874]);
      assert.deepEqual(ids(find(db, query('clas 杏篇'))), [37874]);
      assert.deepEqual(ids(find(db, query('恋人不行'))), [524707, 587454, 10]);
      assert.deepEqual(ids(find(db, query('白2'))), [161610, 69496]);
      for (const title of [
        'CLANNAD AFTER STORY',
        'CLANNAD ～AFTER STORY～',
        'CLANNAD 〜AFTER STORY〜',
      ]) {
        assert.deepEqual(ids(find(db, query(title))), [876, 37874]);
      }
      assert.equal(ids(find(db, query('CLANNAD ～AFTER STORY～另一个世界 杏篇')))[0], 37874);
    }
    const page1 = searchCatalog(db, query('clas', { limit: '1', sort: 'date' }));
    const page2 = searchCatalog(db, query('clas', { limit: '1', sort: 'date', page: '2' }));
    assert.equal(page1.total, 3);
    assert.equal(page2.total, 3);
    assert.deepEqual([...ids(page1), ...ids(page2)], [2, 37874]);
    const page4 = searchCatalog(db, query('clas', { limit: '1', page: '4' }));
    assert.equal(page4.total, 3);
    assert.deepEqual(ids(page4), []);
    assert.deepEqual(ids(searchCatalog(db, query('clas', { year: '2008' }))), [876, 37874]);
    assert.deepEqual(ids(searchCatalog(db, new URLSearchParams({ q: '白2' }))), [69496]);
    assert.deepEqual(ids(searchCatalog(db, new URLSearchParams({ q: '孤独' }))), [328609]);
    assert.deepEqual(ids(searchCatalog(db, query('孤独'))), [504554, 328609]);
    assert.equal(searchCatalog(db, query('cl', { sort: 'score' })).items[0].bangumi_id, 5);
    assert.equal(searchCatalog(db, query('〜')).total, 0);
  } finally {
    db.close();
  }
});

test('任意编目标题支持三字跳字、重复字、数字续作及繁简符号归一', () => {
  const db = openDatabase(':memory:');
  try {
    const put = (id, name, name_cn = '', infobox = []) =>
      upsertSubject(db, { id, type: 2, name, name_cn, infobox });
    const first = (q) => search(db, new URLSearchParams({ q })).items[0]?.bangumi_id;
    // Unrelated IDs demonstrate ranking depends on title content, not a known work ID.
    put(901, 'ONE PUNCH MAN', '一拳超人');
    put(902, '魔法少女まどか☆マギカ', '魔法少女小圓');
    put(903, '氷の城壁', '冰之城牆');
    put(904, 'WHITE ALBUM Ⅱ', '白色相簿二');
    put(905, '白蛇2：青蛇劫起');
    put(906, '我是江小白 第二季');
    put(907, '测试一下');
    put(908, '测A试再测试');
    put(909, '前传番～晚安～', '', [{ key: '别名', value: '月光：再會！' }]);
    put(910, '孤独 城');
    put(911, '望山', '', [{ key: '别名', value: '看海' }]);
    put(183878, 'ヴァイオレット・エヴァーガーデン', '紫罗兰永恒花园');

    assert.equal(first('一拳人'), 901);
    assert.equal(first('魔圆'), 902);
    assert.equal(first('冰牆'), 903);
    assert.equal(first('白２'), 904);
    assert.equal(first('ＷＨＩＴＥ・ＡＬＢＵＭ：II！'), 904);
    assert.equal(first('月光 再会'), 909);
    assert.equal(first('京紫'), 183878);
    assert.equal(first('测试试'), 908);
    assert.equal(first('城孤'), undefined);
    assert.equal(first('山海'), undefined);
  } finally {
    db.close();
  }
});

test('目录改名和归档索引重建更新标题索引且可回滚', () => {
  const db = openDatabase(':memory:');
  try {
    const id = upsertSubject(db, raw());
    upsertSubject(db, { ...raw(), name_cn: '更新后的作品名', infobox: [] });
    assert.equal(search(db, 'q=FRIEREN').total, 0);
    transaction(db, () => {
      db.prepare('INSERT INTO subject_aliases VALUES (?,?)').run(id, '【Archive】〜Alias〜');
      rebuildSubjectIndex(db, id);
    });
    assert.equal(search(db, 'q=Archive+Alias').items[0].id, id);
    assert.throws(
      () =>
        transaction(db, () => {
          upsertSubject(db, { ...raw(), infobox: [] });
          throw new Error('rollback');
        }),
      /rollback/,
    );
    assert.equal(search(db, 'q=Archive+Alias').items[0].id, id);
    assert.equal(searchCatalog(db, new URLSearchParams({ q: '更新后的作品名' })).items[0].id, id);
    db.exec(
      "INSERT INTO subject_title_search(subject_title_search, rank) VALUES ('integrity-check', 1)",
    );
  } finally {
    db.close();
  }
});
test('本地检索支持中文短词、FTS长词、别名、季度边界及标签 AND', () => {
  const db = openDatabase(':memory:');
  try {
    transaction(db, () => {
      upsertSubject(db, raw());
      upsertSubject(db, {
        ...raw(2),
        name_cn: '别的作品',
        name: 'Other',
        date: '2023-10-01',
        rating: { score: 6, total: 2 },
        infobox: [],
        tags: [],
      });
      upsertSubject(db, { ...raw(3), nsfw: true });
    });
    assert.equal(search(db, 'q=芙莉').total, 1);
    assert.equal(search(db, 'q=芙莉莲').total, 1);
    assert.equal(search(db, 'q=FRIEREN').total, 1);
    assert.equal(
      search(db, 'year=2023&quarter=3&tag=奇幻&tag=冒险&minScore=8&minVotes=100').total,
      1,
    );
    assert.equal(search(db, 'year=2023&quarter=4').total, 1);
    assert.equal(search(db, 'tag=奇幻&tag=不存在').total, 0);
    assert.equal(search(db, 'limit=1&page=2').items.length, 1);
    assert.equal(search(db, 'q=%25').total, 0);
    assert.equal(search(db, 'q=%27%20OR%201%3D1--').total, 0);
    assert.throws(() => search(db, 'quarter=1'));
    assert.throws(() => search(db, 'sort=DROP'));
    assert.throws(() => search(db, 'limit=1.2'));
  } finally {
    db.close();
  }
});
test('资料更新保持内部ID和笔记关联，整体分数不从单集观感推导', () => {
  const db = openDatabase(':memory:');
  try {
    const bundle = {
      subject: raw(),
      episodes: [{ id: 100, sort: 1, type: 0, name: '冒险结束' }],
      characters: [{ id: 10, name: '芙莉莲', actors: [{ id: 20, name: '种崎敦美' }] }],
      persons: [{ id: 30, name: 'MADHOUSE', relation: '动画制作' }],
    };
    const id = storeBundle(db, bundle);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO notes(id,user_id,subject_id,episode_id,scope,created_at,deleted_at) VALUES('note','local-user',?,'bgm-episode-100','episode',?,NULL)",
    ).run(id, now);
    db.prepare(
      "INSERT INTO note_revisions(id,note_id,version,state,body,feeling,scenes,is_public,spoiler,created_at) VALUES('revision','note',1,'published','很好','masterpiece','[]',0,NULL,?)",
    ).run(now);
    assert.equal(
      storeBundle(db, { ...bundle, subject: { ...raw(), name_cn: '更新后的名称' } }),
      id,
    );
    assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM overall_ratings').get().n, 0);
    assert.equal(getSubject(db, id).characters[0].actors[0].name, '种崎敦美');
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO note_revisions(id,note_id,version,state,body,feeling,scenes,is_public,spoiler,created_at) VALUES('bad','note',2,'published','泄露',NULL,'[]',1,NULL,?)",
        )
        .run(now),
    );
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO notes(id,user_id,subject_id,episode_id,scope,created_at,deleted_at) VALUES('wrong','local-user',?,'missing','episode',?,NULL)",
        )
        .run(id, now),
    );
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO overall_ratings(id,user_id,subject_id,score,rated_at) VALUES('score','local-user',?,11,?)",
        )
        .run(id, now),
    );
  } finally {
    db.close();
  }
});
test('归档补充不覆盖完整详情缓存，事务失败不会留下半份资料', () => {
  const db = openDatabase(':memory:');
  try {
    const id = storeBundle(db, { subject: raw(), episodes: [], characters: [], persons: [] });
    transaction(db, () => upsertSubject(db, { ...raw(), score: 9.2, rating: undefined }));
    assert.equal(getSubject(db, id).source.detailComplete, true);
    assert.throws(() =>
      transaction(db, () => {
        upsertSubject(db, raw(99));
        throw new Error('rollback');
      }),
    );
    assert.equal(db.prepare('SELECT count(*) n FROM subjects WHERE bangumi_id=99').get().n, 0);
  } finally {
    db.close();
  }
});
test('官方归档原始wiki和大小写重复标签可幂等导入', () => {
  const db = openDatabase(':memory:');
  try {
    const rawArchive = {
      ...raw(),
      infobox: '{{Infobox animanga/TVAnime}}',
      tags: [{ name: 'TV' }, { name: 'tv' }, { name: 'ＴＶ' }],
      meta_tags: ['TV'],
    };
    const id = transaction(db, () => upsertSubject(db, rawArchive));
    assert.equal(
      transaction(db, () => upsertSubject(db, rawArchive)),
      id,
    );
    assert.equal(search(db, 'tag=tv').total, 1);
    assert.deepEqual(getSubject(db, id).tags, ['tv']);
  } finally {
    db.close();
  }
});

test('catalog pages follow local and external commits, omit rolled-back changes, and isolate readers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-cache-'));
  const file = join(dir, 'db.sqlite');
  const db = openDatabase(file),
    external = openDatabase(file);
  try {
    const id = upsertSubject(db, raw());
    const page = () => search(db, 'q=Frieren');
    page().items[0].name_cn = 'changed client copy';
    assert.equal(page().items[0].name_cn, raw().name_cn);
    db.exec('BEGIN');
    db.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(id);
    assert.equal(page().total, 0);
    db.exec('ROLLBACK');
    assert.equal(page().total, 1);
    external.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(id);
    assert.equal(page().total, 0);
    db.prepare('UPDATE subjects SET nsfw=0 WHERE id=?').run(id);
    assert.equal(page().total, 1);
  } finally {
    external.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
