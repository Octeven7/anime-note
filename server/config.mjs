const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export const SESSION_COOKIE_SECURE = '__Host-paper-screen-session';
export const SESSION_COOKIE_DEVELOPMENT = 'paper-screen-session';
export const SESSION_MAX_AGE_SECONDS = SESSION_TTL_SECONDS;

function truthy(value) {
  return /^(1|true|yes)$/i.test(String(value ?? '').trim());
}

function normalizedOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('APP_ORIGIN is required');
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('APP_ORIGIN must be a valid absolute URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol))
    throw new Error('APP_ORIGIN must use http or https');
  if (parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error('APP_ORIGIN must not contain credentials, a query, or a fragment');
  if (parsed.pathname !== '/') throw new Error('APP_ORIGIN must not contain a path');
  return {
    origin: parsed.origin,
    host: parsed.host,
    protocol: parsed.protocol,
    hostname: parsed.hostname,
  };
}

/**
 * APP_MODE is intentionally explicit for deployed invite instances. Local desktop
 * startup keeps the historical default unless NODE_ENV declares a production run.
 */
export function loadRuntimeConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const mode = String(env.APP_MODE ?? 'local')
    .trim()
    .toLowerCase();
  if (!['local', 'invite'].includes(mode)) throw new Error('APP_MODE must be local or invite');
  if (production && mode !== 'invite')
    throw new Error('NODE_ENV=production requires APP_MODE=invite');
  const shareCardsEnabled =
    env.APP_SHARE_CARDS_ENABLED === undefined ? !production : truthy(env.APP_SHARE_CARDS_ENABLED);
  if (mode === 'local')
    return {
      mode,
      production,
      shareCardsEnabled,
      appOrigin: null,
      appHost: null,
      secureCookies: false,
      allowInsecureLoopback: false,
      sessionCookieName: SESSION_COOKIE_DEVELOPMENT,
      sessionMaxAge: SESSION_TTL_SECONDS,
    };

  const origin = normalizedOrigin(env.APP_ORIGIN);
  if (production && origin.protocol !== 'https:')
    throw new Error('Production APP_ORIGIN must be an HTTPS origin');
  if (production && truthy(env.AUTH_ALLOW_INSECURE_LOOPBACK))
    throw new Error('AUTH_ALLOW_INSECURE_LOOPBACK is not allowed in production');
  const allowInsecureLoopback = truthy(env.AUTH_ALLOW_INSECURE_LOOPBACK);
  if (origin.protocol === 'http:') {
    if (!allowInsecureLoopback)
      throw new Error('HTTP APP_ORIGIN requires AUTH_ALLOW_INSECURE_LOOPBACK=true');
    if (!LOOPBACK_HOSTS.has(origin.hostname))
      throw new Error('HTTP APP_ORIGIN is only allowed for a loopback host');
  }
  return {
    mode,
    production,
    shareCardsEnabled,
    appOrigin: origin.origin,
    appHost: origin.host,
    secureCookies: origin.protocol === 'https:',
    communityEnabled: truthy(env.APP_COMMUNITY_ENABLED),
    publicSignupEnabled: truthy(env.APP_PUBLIC_SIGNUP_ENABLED),
    allowInsecureLoopback,
    sessionCookieName:
      origin.protocol === 'https:' ? SESSION_COOKIE_SECURE : SESSION_COOKIE_DEVELOPMENT,
    sessionMaxAge: SESSION_TTL_SECONDS,
  };
}

export function hostIsAllowed(config, host, localPort) {
  if (!host) return false;
  if (config.mode === 'local')
    return [`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(host);
  if (host === config.appHost) return true;
  if (!config.allowInsecureLoopback) return false;
  // Vite's proxy rewrites Host to the loopback API address. This exception is
  // opt-in only and never trusts X-Forwarded-Host.
  return [`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(host);
}

export function originIsAllowed(config, origin) {
  if (config.mode === 'local') return true;
  return typeof origin === 'string' && origin !== 'null' && origin === config.appOrigin;
}

export function requireRuntimeConfig(env = process.env) {
  return loadRuntimeConfig(env);
}

/**
 * Accepts either a config returned by loadRuntimeConfig or a small explicit
 * object from an embedding/test entry point, while keeping the same fail-closed
 * origin rules.
 */
export function completeRuntimeConfig(config) {
  if (!config) return loadRuntimeConfig({ APP_MODE: 'local', NODE_ENV: 'test' });
  if (!config.mode || config.mode === 'local')
    return {
      ...loadRuntimeConfig({ APP_MODE: 'local', NODE_ENV: 'test' }),
      ...config,
      mode: 'local',
    };
  const loaded = loadRuntimeConfig({
    APP_MODE: 'invite',
    APP_ORIGIN: config.appOrigin,
    AUTH_ALLOW_INSECURE_LOOPBACK: config.allowInsecureLoopback ? 'true' : '',
    APP_COMMUNITY_ENABLED: config.communityEnabled ? 'true' : '',
  });
  return { ...loaded, ...config };
}
