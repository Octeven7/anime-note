import { api, download, UPLOAD_TIMEOUT_MS } from './api';

const MiB = 1024 * 1024;
export const restoreFileLimit = 128 * MiB;
type Batch = { note_id: string; images: string };
export type RestoreFile = { backup: unknown; groups: Batch[][] };
const bytes = (value: unknown) => new Blob([JSON.stringify(value)]).size;

export async function downloadPersonalBackup(accountId: string | null) {
  const value = await api('/api/me/backup', { accountId, timeoutMs: UPLOAD_TIMEOUT_MS });
  const size = download(`团子手记-个人备份-${new Date().toISOString().slice(0, 10)}.json`, value);
  try {
    prepareRestoreFile(value, size);
    return '备份已生成，请妥善保管下载文件。';
  } catch (e) {
    return '备份已生成。' + (e as Error).message;
  }
}

// Preserve the ordinary restore contract for small files. The manifest keeps the
// exact order of note IDs, so the server can reject missing or misplaced images.
export function prepareRestoreFile(value: unknown, size: number): RestoreFile {
  if (size <= 16 * MiB) return { backup: value, groups: [] };
  if (size > restoreFileLimit)
    throw Error('网页恢复文件上限为 128 MiB。请保留原文件，不要公开分享。');
  const original = value as { data?: { companionBatches?: Batch[] } };
  const batches = original.data?.companionBatches;
  const tooLarge = '除截图外的备份内容超过 16 MiB，网页无法恢复。请保留原文件。';
  if (!Array.isArray(batches) || !batches.length) throw Error(tooLarge);
  const groups: Batch[][] = [];
  let total = 0,
    groupBytes = 0;
  for (const row of batches) {
    if (
      typeof row?.note_id !== 'string' ||
      typeof row.images !== 'string' ||
      Object.keys(row).length !== 2
    )
      throw Error('备份里的截图批次格式无效。');
    total += new Blob([row.images]).size;
    if (total > 100 * MiB) throw Error('备份截图超过 100 MiB，请保留原文件。');
    const length = bytes(row) + 1;
    if (length > 15 * MiB) throw Error('单批截图过大，请保留原文件。');
    if (
      !groups.length ||
      groupBytes + length > 15 * MiB ||
      groups[groups.length - 1].length >= 1000
    ) {
      groups.push([]);
      groupBytes = 0;
    }
    groups[groups.length - 1].push(row);
    groupBytes += length;
  }
  const backup = {
    ...original,
    data: { ...original.data, companionBatches: batches.map(({ note_id }) => ({ note_id })) },
  };
  if (bytes(backup) > 16 * MiB) throw Error(tooLarge);
  return { backup, groups };
}

export class RestoreTransfer {
  private controller = new AbortController();
  private upload?: string;
  private accountId: string | null;
  constructor(accountId: string | null) {
    this.accountId = accountId;
  }

  async preview<T>(file: RestoreFile, progress: (message: string) => void) {
    let start = 0;
    for (const [index, batches] of file.groups.entries()) {
      progress(`正在上传截图，第 ${index + 1} / ${file.groups.length} 批。尚未写入手记。`);
      const result = await api<{ upload: string; next: number }>('/api/me/backup/parts', {
        method: 'POST',
        accountId: this.accountId,
        signal: this.controller.signal,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        body: { upload: this.upload, start, batches },
      });
      if (
        !result.upload ||
        (this.upload && result.upload !== this.upload) ||
        result.next !== start + batches.length
      )
        throw Error('截图上传中断，请重新预检。');
      this.upload = result.upload;
      start = result.next;
    }
    progress('正在预检整份备份…');
    return this.request<T>({ backup: file.backup, dryRun: true });
  }
  confirm<T>(file: RestoreFile, choices: string, token: string) {
    return this.request<T>({ backup: file.backup, dryRun: false, choices, token });
  }
  private request<T>(body: object) {
    return api<T>('/api/me/backup/restore', {
      method: 'POST',
      accountId: this.accountId,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      signal: this.controller.signal,
      body: { ...body, upload: this.upload },
    });
  }
  cancel() {
    this.controller.abort();
    if (this.upload) {
      // Disconnected clients also have a server-side expiry.
      void api('/api/me/backup/parts', {
        method: 'POST',
        accountId: this.accountId,
        body: { upload: this.upload, cancel: true },
      }).catch(() => {});
      this.upload = undefined;
    }
  }
}
