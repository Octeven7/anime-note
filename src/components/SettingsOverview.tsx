import { ChevronRight, Database, Eye, Link2 } from 'lucide-react';
import { api, useRemote } from '../lib/api';
import { isCommunityDisabled, type Preferences } from '../lib/community';
import { useAccount, usePersonalScope } from './Account';
import { useBangumiConnection } from './BangumiConnection';

/** 数据概览顶部：四个数字，点开就是对应的书架或笔记。 */
export function RecordTiles({
  revision,
  year,
  feelings,
}: {
  revision: number;
  year: number;
  feelings: number | null;
}) {
  const scope = usePersonalScope();
  const shelf = useRemote<{ counts?: Record<string, number> }>(
    `settings-shelf:${revision}`,
    (signal, ctx) =>
      api('/api/me/collections?status=&page=1&limit=1', { signal, accountId: ctx.accountId }),
    scope,
  );
  const notes = useRemote<{ total: number }>(
    `settings-notes:${revision}`,
    (signal, ctx) => api('/api/me/notes?page=1&limit=1', { signal, accountId: ctx.accountId }),
    scope,
  );
  const counts = shelf.data?.counts;
  const tiles: [string, string, number | null | undefined, string][] = [
    ['在看', '部', counts?.doing, '#/library?status=doing'],
    ['看完', '部', counts?.done, '#/library?status=done'],
    ['写下的笔记', '篇', notes.data?.total, '#/library/notes'],
    [`${year} 年标过观感`, '集', feelings, ''],
  ];
  return (
    <ul className="set-tiles">
      {tiles.map(([label, unit, value, href]) => {
        const body = (
          <>
            <span>{label}</span>
            <strong>
              {value ?? '–'}
              <small>{unit}</small>
            </strong>
          </>
        );
        return <li key={label}>{href ? <a href={href}>{body}</a> : <div>{body}</div>}</li>;
      })}
    </ul>
  );
}

/** 数据概览底部：几项设置现在是什么状态，点开去修改。 */
export function SettingsStatus({ navigate }: { navigate: (url: string) => void }) {
  const account = useAccount();
  const scope = usePersonalScope();
  const bangumi = useBangumiConnection();
  const prefs = useRemote<Preferences | null>(
    'settings-status-preferences',
    (signal, ctx) =>
      api<Preferences>('/api/me/preferences', { signal, accountId: ctx.accountId }).catch((e) => {
        if (isCommunityDisabled(e)) return null;
        throw e;
      }),
    { ...scope, enabled: scope.enabled && account.mode === 'invite' },
  );
  const items = [
    prefs.data && {
      icon: Eye,
      url: '/settings/account',
      title: '个人主页',
      text: prefs.data.publicProfile ? '已公开' : '未公开',
    },
    {
      icon: Link2,
      url: '/settings/bangumi',
      title: 'Bangumi',
      text: bangumi.data?.connection
        ? `已绑定 @${bangumi.data.connection.username}`
        : bangumi.data?.enabled
          ? '未绑定，可导入收藏'
          : '可导入公开收藏',
    },
    { icon: Database, url: '/settings/data', title: '个人备份', text: '下载或恢复全部记录' },
  ].filter((item) => !!item);
  return (
    <div className="set-status">
      {items.map((item) => (
        <a
          key={item.url}
          href={`#${item.url}`}
          onClick={(e) => {
            e.preventDefault();
            navigate(item.url);
          }}
        >
          <item.icon size={18} aria-hidden="true" />
          <span className="pref-text">
            <strong>{item.title}</strong>
            <span className="side-sub">{item.text}</span>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </a>
      ))}
    </div>
  );
}
