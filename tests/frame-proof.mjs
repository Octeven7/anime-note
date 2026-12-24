import assert from 'node:assert/strict';
export function checkFrames(batch, note, images) {
  assert.equal(note.subjectId, batch.subjectId);
  assert.equal(note.episodeId, batch.episodeId);
  assert.equal(note.draft.visibility, 'private');
  assert.equal(note.draft.scenes.length, batch.rows.length);
  assert.equal(images.length, batch.rows.length);
  const byId = new Map(images.map((row) => [row.sceneId, row]));
  assert.equal(byId.size, images.length);
  for (const [index, row] of batch.rows.entries()) {
    const scene = note.draft.scenes[index];
    const time = new Date(row.seconds * 1000).toISOString().slice(14, 19);
    assert.ok(scene.sceneId);
    assert.equal(scene.text, row.text);
    assert.equal(scene.time, time);
    const image = byId.get(scene.sceneId);
    assert.equal(image?.time, time);
    assert.ok(image.image === row.image, '错图 ' + index);
    byId.delete(scene.sceneId);
  }
  assert.equal(byId.size, 0);
}
