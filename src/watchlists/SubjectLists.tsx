import { BookmarkPlus } from 'lucide-react';
import { useList, useWatchlists } from './context';
import { MascotArt } from './parts';
import { explain, listUrl } from './model';

/** 详情页的「所属片单」。片单和追番状态互不影响，这里不改追番。 */
export function SubjectLists({ id, title }: { id: string; title: string }) {
  const { phase } = useWatchlists();
  if (phase !== 'enabled' && phase !== 'readOnly') return null;
  return <Card key={id} id={id} title={title} />;
}
function Card({ id, title }: { id: string; title: string }) {
  const { phase, open, locked } = useWatchlists();
  const { data, error, reload } = useList('subject:' + id, '', (c, signal) =>
    c.memberships({ subjectIds: [id], limit: 100 }, signal),
  );
  const lists = data?.items.filter((m) => m.included.includes(id)) ?? [];
  return (
    <div className="card side-card wl-side">
      <div className="side-row">
        <span className="side-label">所属片单{data && ` · ${lists.length}`}</span>
        {phase === 'enabled' && (
          <button
            type="button"
            className="link-button"
            disabled={locked}
            onClick={() => open({ kind: 'assign', subjects: [{ id, title }] })}
          >
            <BookmarkPlus size={15} aria-hidden="true" /> 加入 / 管理
          </button>
        )}
      </div>
      {error && !data ? (
        <p className="side-sub">
          {explain(error)}{' '}
          <button type="button" className="link-button" onClick={reload}>
            重试
          </button>
        </p>
      ) : lists.length ? (
        <ul className="wl-side-list">
          {lists.map(({ list }) => (
            <li key={list.id}>
              <a href={listUrl(list.id)}>
                <MascotArt id={list.mascot} size={24} />
                {list.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="side-sub">{data ? '还没有加入片单。' : '正在读取…'}</p>
      )}
    </div>
  );
}
