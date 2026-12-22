import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { importCompanion } from './companion.mjs';

test('陪看里写的文字进入名场面描述，不写进笔记标题和正文', () => {
  const db = openDatabase(':memory:');
  try {
    const subjectId = storeBundle(db, {
      subject: { id: 1, type: 2, name: '动画' },
      episodes: [{ id: 2, sort: 1, type: 0 }],
      characters: [],
      persons: [],
    });
    const note = importCompanion(db, LOCAL_USER_ID, {
      id: crypto.randomUUID(),
      subjectId,
      episodeId: 'bgm-episode-2',
      rows: [
        { seconds: 3810, text: '流星划过', image: '' },
        { seconds: 3899, text: '', image: '' },
      ],
    });
    assert.deepEqual(
      note.draft.scenes.map((s) => [s.time, s.text]),
      [
        ['1:03:30', '流星划过'],
        ['1:04:59', ''],
      ],
    );
    assert.equal(note.draft.body, '');
    assert.ok(!note.draft.title);
  } finally {
    db.close();
  }
});
