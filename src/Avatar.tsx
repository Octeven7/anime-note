import { useEffect, useState, useRef } from 'react';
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

export function AvatarSettings() {
  const { accountId } = useAccount(),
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
    <section className="card data-section">
      <strong>个人头像</strong>
      <p className="side-sub">头像公开显示，图片将居中裁切。支持 PNG、JPEG、WebP，最大 5 MB。</p>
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
      <Button disabled={busy} onClick={() => input.current?.click()}>
        {busy ? '处理中…' : '上传头像'}
      </Button>{' '}
      <Button disabled={busy} variant="outline" onClick={() => void save()}>
        恢复默认
      </Button>{' '}
      <span role="status">{message}</span>
    </section>
  );
}
