import { readdirSync } from 'node:fs';

// The admin log only holds values from fixed lists. Anything else, including messages that
// quote user input and rows left by older versions, becomes OTHER_CODE.
// A new code belongs here and in src/lib/adminFailures.ts. Tests compare both with the source.
export const OTHER_CODE = 'OTHER_CODE';
export const operationCodes = new Set([
  OTHER_CODE,
  'VALIDATION_ERROR',
  'INVALID_INVITE',
  'INVALID_CREDENTIALS',
  'INVALID_OLD_PASSWORD',
  'PASSWORD_MISMATCH',
  'AUTH_REQUIRED',
  'SESSION_INVALID',
  'SESSION_MISSING',
  'EXPECTED_USER_REQUIRED',
  'ACCOUNT_CHANGED',
  'ORIGIN_FORBIDDEN',
  'HOST_FORBIDDEN',
  'FORBIDDEN',
  'FEATURE_DISABLED',
  'NOT_FOUND',
  'ROUTE_NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'PAYLOAD_TOO_LARGE',
  'REQUEST_TIMEOUT',
  'CONFLICT',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'USERNAME_TAKEN',
  'INVALID_EMAIL_TOKEN',
  'EMAIL_BIND_ACCOUNT_MISMATCH',
  'EMAIL_ALREADY_BOUND',
  'EMAIL_UNAVAILABLE',
  'EPISODE_ALREADY_WATCHED',
  'UPSTREAM_ERROR',
  'INTERNAL_ERROR',
  'INTERNAL_CODE',
  'INTERNAL_DB',
  'INTERNAL_DB_BUSY',
  'INTERNAL_DB_FULL',
  'IMPORT_PREVIEW_STALE',
  'IMPORT_BUSY',
  'IMPORT_CAPACITY',
  'BGM_USER_MISSING',
  'BGM_PAGE_MISSING',
  'BGM_LINK_MISSING',
  'BGM_LINK_REQUIRED',
  'BGM_THROTTLED',
  'BGM_BINDING_CHANGED',
  'BGM_REAUTH_REQUIRED',
  'BGM_READ_TIMEOUT',
  'BGM_READ_NETWORK',
  'BGM_READ_INVALID',
  'BGM_READ_UPSTREAM',
  'BGM_SOURCE_INVALID',
  'BGM_AUTH_BUSY',
  'BGM_AUTH_STARTED',
  'BGM_AUTH_REUSED',
  'BGM_AUTH_CONNECTED',
  'BGM_AUTH_NO_SESSION',
  'BGM_AUTH_DENIED',
  'BGM_AUTH_SESSION',
  'BGM_AUTH_EXPIRED',
  'BGM_AUTH_STATE',
  'BGM_AUTH_CHANGED',
  'BGM_AUTH_CODE',
  'BGM_AUTH_EXCHANGE',
  'BGM_AUTH_PROFILE',
  'BGM_AUTH_STORE',
  'BGM_AUTH_CONFIG',
  // Watchlists ship in the same release. Listed ahead of the merge.
  'WL_DAILY_PENDING',
  'WL_LIMIT_REACHED',
  'WL_NAME_EXISTS',
  'WL_PLAN_STALE',
  'WL_READ_ONLY',
  'WL_RECEIPT_UNKNOWN',
  'WL_REQUEST_REUSED',
  'WL_SCOPE_REQUIRED',
  'WL_STALE',
  'WL_STORAGE_UNAVAILABLE',
  'WL_SUBJECT_UNAVAILABLE',
  'WL_TOO_LARGE',
  'WL_UNDO_EXPIRED',
  'WL_UNSUPPORTED',
  'WL_UPLOAD_EXPIRED',
]);
export function fixedCode(code) {
  if (code === null || code === undefined) return null;
  return operationCodes.has(code) ? code : OTHER_CODE;
}

// Used when a response carries no known code of its own.
const byStatus = {
  405: 'METHOD_NOT_ALLOWED',
  408: 'REQUEST_TIMEOUT',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  502: 'UPSTREAM_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};
export function failureCode(status, code) {
  return operationCodes.has(code) ? code : (byStatus[status] ?? null);
}

export function crashCode(error) {
  if (error?.code === 'ERR_SQLITE_ERROR') {
    // The low byte is SQLite's primary result code.
    const primary = error.errcode & 255;
    if (primary === 5 || primary === 6) return 'INTERNAL_DB_BUSY';
    return primary === 13 ? 'INTERNAL_DB_FULL' : 'INTERNAL_DB';
  }
  const programming = [TypeError, RangeError, ReferenceError, SyntaxError];
  return programming.some((type) => error instanceof type) ? 'INTERNAL_CODE' : 'INTERNAL_ERROR';
}

const sources = new Set(readdirSync(new URL('.', import.meta.url)).filter((x) => /\.mjs$/.test(x)));
/** What a server log may say about an unexpected error: a fixed code and our own file names
 * and line numbers. Error messages can quote notes, search terms or credentials. */
export function crashReport(error) {
  const { stack, message } = error ?? {};
  const at = [];
  if (typeof stack === 'string') {
    // Skip the message, which could imitate a stack line.
    const start = message ? stack.indexOf(message) + String(message).length : 0;
    for (const line of stack.slice(start).split('\n')) {
      const [, file, row] =
        line.match(/^\s+at .*[\\/]server[\\/]([\w-]+\.mjs):(\d+):\d+\)?$/) ?? [];
      if (sources.has(file)) at.push(`${file}:${row}`);
      if (at.length === 3) break;
    }
  }
  return { code: crashCode(error), at: at.join(' < ') || null };
}
