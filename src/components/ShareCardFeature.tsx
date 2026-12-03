import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import type { ShareCardDialog } from './ShareCard';

const ShareDialog =
  (import.meta.env.VITE_SHARE_CARDS_ENABLED ?? (import.meta.env.DEV ? 'true' : 'false')) === 'true'
    ? lazy(() =>
        import('./ShareCard').then(({ ShareCardDialog }) => ({ default: ShareCardDialog })),
      )
    : null;

export const shareCardsEnabled = ShareDialog !== null;

export function ShareCardFeature(props: ComponentProps<typeof ShareCardDialog>) {
  if (!ShareDialog) return null;
  return (
    <Suspense fallback={null}>
      <ShareDialog {...props} />
    </Suspense>
  );
}
