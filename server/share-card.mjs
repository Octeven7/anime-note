import { InputError } from './catalog.mjs';
import {
  annualStats,
  getNote,
  notebookSummary,
  object,
  ServiceError,
  string,
} from './personal.mjs';

function cardSubject(db, id) {
  const subject = db
    .prepare('SELECT id,bangumi_id,name,name_cn FROM subjects WHERE id=? AND nsfw=0')
    .get(id);
  if (!subject) throw new ServiceError(404, '作品不存在或不支持生成分享卡片');
  return {
    id,
    title: subject.name_cn || subject.name,
    posterPath: subject.bangumi_id ? `/api/posters/${subject.bangumi_id}` : null,
  };
}

export function shareCardData(db, userId, input, siteUrl) {
  object(input, ['kind', 'subjectId', 'noteId', 'year', 'includeText', 'includePotentialSpoilers']);
  const brand = { siteName: '团子手记', siteUrl };
  if (input.kind === 'year') {
    const params = new URLSearchParams();
    if (input.year !== undefined) params.set('year', String(input.year));
    return { ...brand, kind: input.kind, ...annualStats(db, userId, params) };
  }
  if (input.kind === 'curve') {
    const subject = cardSubject(db, string(input.subjectId, '作品ID'));
    const found = new Map(
      notebookSummary(db, userId, subject.id).episodes.map((entry) => [
        entry.episodeId,
        entry.feeling,
      ]),
    );
    const points = db
      .prepare('SELECT id,sort FROM episodes WHERE subject_id=? AND type=0 ORDER BY sort,id')
      .all(subject.id)
      .map((row) => ({
        episodeId: row.id,
        episodeNumber: row.sort,
        feeling: found.get(row.id) ?? null,
      }));
    return { ...brand, kind: input.kind, subject, points };
  }
  if (input.kind === 'episode') {
    const note = getNote(db, userId, string(input.noteId, '笔记ID'));
    if (note.scope !== 'episode') throw new InputError('请选一条单集手记');
    if (
      [input.includeText, input.includePotentialSpoilers].some(
        (value) => value !== undefined && typeof value !== 'boolean',
      )
    )
      throw new InputError('无效的分享选项');
    const subject = cardSubject(db, note.subjectId);
    const content = note.published ?? note.draft;
    const hasText = !!(content.title?.trim() || content.body.trim());
    const spoiler = content.spoiler === true;
    const spoilerUnknown = content.spoiler === null;
    const showText =
      input.includeText === true &&
      ((!spoiler && !spoilerUnknown) || input.includePotentialSpoilers === true);
    return {
      ...brand,
      kind: input.kind,
      subject,
      episodeNumber: note.episode.sort,
      episodeTitle: note.episode.name_cn || note.episode.name,
      feeling: content.feeling,
      hasText,
      spoiler,
      spoilerUnknown,
      ...(showText ? { title: content.title, body: content.body } : {}),
    };
  }
  throw new InputError('无效的分享卡片类型');
}
