import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './database.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { resolveUser } from './auth.mjs';

function parse(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i];
    if (value === '--dry-run') flags.set('dry-run', true);
    else if (value === '--user') flags.set('user', argv[++i]);
    else if (value.startsWith('--user=')) flags.set('user', value.slice(7));
    else positional.push(value);
  }
  return { positional, flags };
}
const { positional, flags } = parse(process.argv.slice(2));
const [action, path] = positional;
const inviteMode = String(process.env.APP_MODE ?? 'local').toLowerCase() === 'invite';
const db = openDatabase();
try {
  const defaultUser = inviteMode ? null : LOCAL_USER_ID;
  const userReference = flags.get('user') || defaultUser;
  if (!userReference)
    throw new Error(
      'Invite mode requires --user <username|userId> so the import target is explicit',
    );
  const user = resolveUser(db, userReference);
  if (inviteMode && user.id === LOCAL_USER_ID)
    throw new Error('The local-user profile cannot own invite-mode records');
  if (action === 'export') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outputPath = resolve(
      path ||
        `data/backups/personal-${user.id === LOCAL_USER_ID ? '' : `${user.id}-`}${stamp}.json`,
    );
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(exportPersonal(db, user.id), null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
    console.log(
      user.id === LOCAL_USER_ID
        ? `Saved personal backup: ${outputPath}`
        : `Saved personal backup for ${user.username || user.id}: ${outputPath}`,
    );
  } else if (action === 'restore' || action === 'import') {
    if (!path)
      throw new Error('Provide a backup file; optional --dry-run --user <username|userId>');
    console.log(
      JSON.stringify(
        restorePersonal(db, JSON.parse(readFileSync(path, 'utf8')), {
          dryRun: flags.get('dry-run') === true,
          userId: user.id,
        }),
      ),
    );
  } else
    throw new Error(
      'Usage: personal-cli.mjs export [output.json] [--user <username|userId>] | restore <backup.json> [--dry-run] [--user <username|userId>]',
    );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
