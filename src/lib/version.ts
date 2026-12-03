/**
 * 版本号统一写成 vx.x.x。package.json 里是 x.x.x，构建时由 Vite 注入；
 * 这里再规范一次，避免出现 vv0.2.1 或缺少前缀的写法。
 */
export function formatVersion(raw: string | undefined | null): string {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/i.exec((raw ?? '').trim());
  return match ? `v${match[1]}.${match[2]}.${match[3]}` : '';
}

export const APP_VERSION = formatVersion(
  typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : undefined,
);
