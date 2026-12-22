import { useEffect, useState, useRef, type ReactNode } from 'react';
import { useAccount } from './components/Account';
import { api } from './lib/api';
import { Button } from './components/ui/button';

export function Avatar({ id, name }: { id?: string; name?: string }) {
  const [version, set] = useState(0);
  const src = '/api/avatars/' + id + '?v=' + version;
  const [loaded, ready] = useState('');
  useEffect(() => {
    const change = () => set(Date.now());
    window.addEventListener('avatar-change', change);
    return () => window.removeEventListener('avatar-change', change);
  }, []);
  return id ? (
    <span
      style={{
        position: 'relative',
        display: 'grid',
        placeItems: 'center',
        width: '100%',
        height: '100%',
        borderRadius: '50%',
        overflow: 'hidden',
      }}
    >
      {name?.[0] || '?'}
      <img
        alt=""
        key={src}
        loading="lazy"
        src={src}
        onLoad={() => ready(src)}
        style={{
          position: 'absolute',
          width: '100%',
          height: '100%',
          opacity: loaded === src ? 1 : 0,
        }}
      />
    </span>
  ) : (
    name?.[0] || '?'
  );
}

/** 头像与上传按钮排成一行，children 放名字等资料。 */
export function AvatarSettings({ children }: { children?: ReactNode }) {
  const { accountId, user } = useAccount(),
    input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false),
    [message, set] = useState('');
  async function save(file?: File) {
    setBusy(true);
    set('');
    try {
      let rgb = null;
      if (file) {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5242880)
          throw Error('请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片');
        const bitmap = await createImageBitmap(file);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 128;
        const ctx = canvas.getContext('2d')!,
          side = Math.min(bitmap.width, bitmap.height);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 128, 128);
        ctx.drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          128,
          128,
        );
        bitmap.close();
        const data = ctx.getImageData(0, 0, 128, 128).data;
        let bytes = '';
        for (let i = 0; i < data.length; i += 4)
          bytes += String.fromCharCode(data[i], data[i + 1], data[i + 2]);
        rgb = btoa(bytes);
      }
      await api('/api/me/avatar', { method: 'POST', accountId, body: { rgb } });
      window.dispatchEvent(new Event('avatar-change'));
      set('头像已更新');
    } catch (e) {
      set(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="set-profile">
      <span className="avatar large">
        <Avatar id={user?.id} name={user?.displayName || '我'} />
      </span>
      <span className="pref-text">
        {children}
        <span className="side-sub">
          {message ? (
            <span role="status">{message}</span>
          ) : (
            'PNG、JPEG、WebP，最大 5 MB，居中裁切。'
          )}
        </span>
      </span>
      <input
        hidden
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void save(file);
        }}
      />
      <span className="set-actions">
        <Button
          variant="outline"
          className="small"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? '处理中…' : '上传头像'}
        </Button>
        <Button variant="ghost" className="small" disabled={busy} onClick={() => void save()}>
          恢复默认
        </Button>
      </span>
    </div>
  );
}
