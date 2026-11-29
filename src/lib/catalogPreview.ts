import type { Page, Subject } from '../types';

// Persist only the public fields rendered by the default catalog grid.
type Card = Pick<
  Subject,
  'id' | 'bangumi_id' | 'name' | 'name_cn' | 'air_date' | 'image_url' | 'score' | 'rating_count'
>;
const key = 'paper-screen:catalog-preview:v1';
const maxAge = 5 * 60_000;

export function saveCatalogPreview(page: Page<Subject>) {
  try {
    const items = page.items.map(
      ({ id, bangumi_id, name, name_cn, air_date, image_url, score, rating_count }) => ({
        id,
        bangumi_id,
        name,
        name_cn,
        air_date,
        image_url,
        score,
        rating_count,
      }),
    );
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), total: page.total, items }));
  } catch {
    // Storage is optional.
  }
}

export function readCatalogPreview(): Page<Card> | null {
  try {
    const { at, total, items } = JSON.parse(localStorage.getItem(key) || 'null');
    if (
      !Number.isFinite(at) ||
      at > Date.now() ||
      Date.now() - at > maxAge ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      !Array.isArray(items) ||
      items.length !== Math.min(25, total)
    )
      return null;
    const cards: Card[] = [];
    for (const {
      id,
      bangumi_id,
      name,
      name_cn,
      air_date,
      image_url,
      score,
      rating_count,
    } of items) {
      if (
        typeof id !== 'string' ||
        !Number.isSafeInteger(bangumi_id) ||
        typeof name !== 'string' ||
        typeof name_cn !== 'string' ||
        !(air_date === null || typeof air_date === 'string') ||
        !(image_url === null || typeof image_url === 'string') ||
        !(score === null || Number.isFinite(score)) ||
        !(rating_count === null || Number.isSafeInteger(rating_count))
      )
        return null;
      cards.push({ id, bangumi_id, name, name_cn, air_date, image_url, score, rating_count });
    }
    return { items: cards, total, page: 1, limit: 25 };
  } catch {
    return null;
  }
}
