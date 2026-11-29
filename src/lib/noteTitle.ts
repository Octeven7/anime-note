import type { Note } from '../types';
export function noteTitle(note: Note) {
  return (
    note.draft.title?.trim() ||
    `${note.subjectTitle} · ${note.scope === 'overall' ? '整体评价' : `第 ${note.episode?.sort ?? '?'} 话感想`}`
  );
}
