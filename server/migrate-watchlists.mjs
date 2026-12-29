// This command creates a new database. It never upgrades the source in place.
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase, restoreSnapshot } from './db-backup.mjs';
import { migrateWatchlists } from './database.mjs';

const [flag, source, snapshot, target, ...extra] = process.argv.slice(2);
if (
  flag !== '--offline' ||
  extra.length ||
  ![source, snapshot, target].every((x) => x && isAbsolute(x))
) {
  throw Error(
    'Usage: node server/migrate-watchlists.mjs --offline SOURCE SNAPSHOT NEW_DATABASE (absolute paths)',
  );
}
// Stop the API, scheduled jobs and other clients for the entire cutover.
const info = await backupDatabase({ source, output: snapshot, offline: true });
if (info.schemaVersion !== 36) throw Error('Expected a v36 source');
const restored = await restoreSnapshot({ snapshot, target, protectedPath: source });
if (restored.schemaVersion !== 36) throw Error('Expected a v36 snapshot');
const db = new DatabaseSync(target);
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
  const version = migrateWatchlists(db);
  console.log(
    JSON.stringify({
      from: 36,
      to: version,
      snapshotBytes: info.size,
      integrity: 'ok',
      foreignKeys: 'ok',
    }),
  );
} finally {
  db.close();
}
