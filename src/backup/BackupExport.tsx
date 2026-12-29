import { useEffect, useRef, useState } from 'react';
import { Check, Download } from 'lucide-react';
import { useAccount } from '../components/Account';
import { ErrorNotice } from '../components/common';
import { Button } from '../components/ui/button';
import { ApiError } from '../lib/api';
import { downloadPersonalBackup, prepareRestoreFile } from '../lib/restoreFile';
import { extractWatchlists, watchlistsApi, type PersonalV3 } from '../lib/watchlistsApi';
import { useWatchlists } from '../watchlists/context';
import { fileNames, listContents, personalContents } from './model';

type Part = { blob: Blob; name: string; contents: string; saved: boolean };
type Outcome =
  | { kind: 'whole'; contents: string; lists: string; warning: string }
  | { kind: 'withoutLists'; contents: string; warning: string }
  | { kind: 'parts'; parts: [Part, Part]; warning: string }
  | { kind: 'plain'; message: string };

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** 文件大到网页恢复不了时提前说，不等到需要恢复时才发现。 */
function sizeWarning(value: unknown, size: number) {
  try {
    prepareRestoreFile(value, size);
    return '';
  } catch (e) {
    return (e as Error).message;
  }
}

export function useBackupExport() {
  const { accountId, generation } = useAccount();
  const { client, phase } = useWatchlists();
  const [busy, setBusy] = useState(false),
    [outcome, setOutcome] = useState<Outcome | null>(null),
    [error, setError] = useState('');
  const life = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, [accountId, generation]);

  async function run() {
    const signal = life.current?.signal;
    if (busy || !signal) return;
    setBusy(true);
    setOutcome(null);
    setError('');
    try {
      let api = client;
      try {
        api ??= await watchlistsApi({ accountId, generation, enabled: true }, signal);
      } catch (e) {
        // 只有服务端确实没有片单时才按旧方式导出，断网等情况照常报错。
        if (!(e instanceof ApiError && (e.status === 404 || e.code === 'WL_UNSUPPORTED'))) throw e;
      }
      if (!api) {
        const message = await downloadPersonalBackup(accountId);
        if (!signal.aborted) setOutcome({ kind: 'plain', message });
        return;
      }
      const result = await api.exportPersonal();
      if (signal.aborted) return;
      if (result.format === 'paper-screen-split') {
        const { personal, watchlists } = result.files;
        const [records, lists] = await Promise.all(
          [personal, watchlists].map(async (blob) => JSON.parse(await blob.text())),
        );
        if (signal.aborted) return;
        setOutcome({
          kind: 'parts',
          warning: sizeWarning(records, personal.size),
          parts: [
            {
              blob: personal,
              name: fileNames.part(1),
              contents: '个人记录：' + (personalContents(records.data) || '草稿和其他记录'),
              saved: false,
            },
            {
              blob: watchlists,
              name: fileNames.part(2),
              contents: listContents(lists),
              saved: false,
            },
          ],
        });
        return;
      }
      const { file } = result;
      const blob = new Blob([JSON.stringify(file)], { type: 'application/json;charset=utf-8' });
      const contents = personalContents(file.data);
      const warning = sizeWarning(file, blob.size);
      if (result.format === 'paper-screen-partial') {
        save(blob, fileNames.withoutLists());
        setOutcome({ kind: 'withoutLists', contents, warning });
        return;
      }
      save(blob, fileNames.whole());
      setOutcome({
        kind: 'whole',
        contents,
        lists: file.version === 3 ? listContents(extractWatchlists(file as PersonalV3)) : '',
        warning,
      });
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return {
    busy,
    error,
    outcome,
    /** 片单功能开着时才提到片单。 */
    withLists: phase === 'enabled' || phase === 'readOnly',
    run: () => void run(),
    close: () => {
      setOutcome(null);
      setError('');
    },
    savePart(index: 0 | 1) {
      if (outcome?.kind !== 'parts') return;
      const part = outcome.parts[index];
      save(part.blob, part.name);
      const parts = outcome.parts.map((p, i) => (i === index ? { ...p, saved: true } : p));
      setOutcome({ ...outcome, parts: parts as [Part, Part] });
    },
  };
}
type Export = ReturnType<typeof useBackupExport>;

export function ExportButton({ backup, disabled }: { backup: Export; disabled: boolean }) {
  return (
    <Button
      type="button"
      className="button-blue"
      disabled={disabled || backup.busy}
      onClick={backup.run}
    >
      <Download size={16} aria-hidden="true" />
      {backup.busy ? '正在准备…' : '下载个人备份'}
    </Button>
  );
}

export function ExportResult({ backup }: { backup: Export }) {
  const { outcome, error, withLists, close } = backup;
  if (error) return <ErrorNotice message={'备份没有生成。' + error} retry={backup.run} />;
  if (!outcome) return null;
  if (outcome.kind === 'plain')
    return (
      <p className="inline-notice" role="status">
        {outcome.message}
      </p>
    );
  if (outcome.kind === 'parts') {
    const left = outcome.parts.filter((p) => !p.saved).length;
    return (
      <div className="restore-plan drop-in" role="group" aria-label="分两份下载备份">
        <p role="status">
          <strong>
            {left === 2
              ? '内容较多，备份分成了两份。'
              : left
                ? '还差 1 份没有下载。'
                : '两份都已开始下载。'}
          </strong>{' '}
          {left ? '两份都下载，才是完整的备份。' : '请把它们放在一起保管，恢复时需要分别选择。'}
        </p>
        <ul className="rs-files">
          {outcome.parts.map((part, i) => (
            <li key={part.name}>
              <span>
                <strong>第 {i + 1} 份</strong>
                <span>{part.contents}</span>
              </span>
              <Button
                type="button"
                variant="outline"
                aria-label={`下载第 ${i + 1} 份`}
                onClick={() => backup.savePart(i as 0 | 1)}
              >
                {part.saved ? (
                  <Check size={16} strokeWidth={3} aria-hidden="true" />
                ) : (
                  <Download size={16} aria-hidden="true" />
                )}
                {part.saved ? '再次下载' : '下载'}
              </Button>
            </li>
          ))}
        </ul>
        {outcome.warning && <ErrorNotice message={'第 1 份：' + outcome.warning} />}
        <div className="data-actions">
          <Button type="button" variant="ghost" onClick={close}>
            关闭
          </Button>
        </div>
      </div>
    );
  }
  const partial = outcome.kind === 'withoutLists';
  return (
    <div className={`backup-status drop-in${partial ? '' : ' is-ok'}`} role="status">
      <span className="backup-icon" aria-hidden="true">
        {partial ? '!' : <Check size={18} strokeWidth={3} />}
      </span>
      <span>
        <strong>{partial ? '备份已下载，但没有包含片单' : '备份已下载，请妥善保管'}</strong>
        <span>
          {[outcome.contents, !partial && outcome.lists].filter(Boolean).join('、')}
          {!outcome.contents && (!partial && outcome.lists ? '，' : '') + '还没有个人记录'}
        </span>
        {partial && (
          <span>片单暂时不能导出，它们还在站内，没有丢失。片单可以导出后，请再备份一次。</span>
        )}
        {!partial && withLists && !outcome.lists && <span>你还没有片单，所以文件里没有片单。</span>}
        {outcome.warning && <span>{outcome.warning}</span>}
      </span>
    </div>
  );
}
