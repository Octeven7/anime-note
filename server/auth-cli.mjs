import { readFileSync } from 'node:fs';
import { openDatabase } from './database.mjs';
import { InputError } from './catalog.mjs';
import {
  createAdminAccount,
  issueInvite,
  resolveUser,
  revokeInvite,
  revokeUserSessions,
} from './auth.mjs';

function parse(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i];
    if (value.startsWith('--')) {
      const [name, inline] = value.slice(2).split('=', 2);
      if (inline !== undefined) flags.set(name, inline);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--'))
        flags.set(name, argv[++i]);
      else flags.set(name, true);
    } else positional.push(value);
  }
  return { positional, flags };
}

function readPipePassword() {
  const value = readFileSync(0, 'utf8');
  return value.split(/\r?\n/, 1)[0];
}

function readHiddenPassword(prompt) {
  if (!process.stdin.isTTY) return Promise.resolve(readPipePassword());
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const done = (error) => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\u0003') {
          done(new Error('已取消'));
          return;
        }
        if (char === '\r' || char === '\n') {
          done();
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (char === '\u0004') {
          done();
          return;
        }
        if (char >= ' ') value += char;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function passwordFrom(flags) {
  if (flags.has('password-stdin') || !process.stdin.isTTY) return readPipePassword();
  const password = await readHiddenPassword('Password: ');
  if (!password) throw new InputError('密码不能为空');
  return password;
}

function usage() {
  return [
    'Usage:',
    '  node server/auth-cli.mjs create-admin --username <name> --display-name <name> [--password-stdin]',
    '  node server/auth-cli.mjs invite issue [--days 7]',
    '  node server/auth-cli.mjs invite revoke (<code> | --id <inviteId>)',
    '  node server/auth-cli.mjs sessions revoke <username|userId>',
    '',
    'Password input is hidden on a terminal. With --password-stdin, pipe the',
    'password as the first line of standard input.',
  ].join('\n');
}

async function main() {
  const [command, subcommand, ...rest] = process.argv.slice(2);
  const db = openDatabase(undefined, { allowWatchlists: true });
  try {
    if (command === 'create-admin') {
      const parsed = parse([subcommand, ...rest].filter((value) => value !== undefined));
      const username =
        (typeof parsed.flags.get('username') === 'string' && parsed.flags.get('username')) ||
        parsed.positional[0];
      const displayName =
        (typeof parsed.flags.get('display-name') === 'string' &&
          parsed.flags.get('display-name')) ||
        parsed.positional[1];
      if (!username || !displayName) throw new InputError('Provide a username and a display name');
      const password = await passwordFrom(parsed.flags);
      const user = await createAdminAccount(db, {
        username,
        displayName,
        password,
      });
      console.log(JSON.stringify(user, null, 2));
      return;
    }
    if (command === 'invite') {
      const parsed = parse([subcommand, ...rest].filter((value) => value !== undefined));
      if (parsed.positional[0] === 'issue' || subcommand === 'issue') {
        const days = Number(parsed.flags.get('days') ?? 7);
        const invite = issueInvite(db, { days });
        console.log(
          JSON.stringify(
            {
              inviteCode: invite.code,
              inviteId: invite.id,
              expiresAt: invite.expiresAt,
            },
            null,
            2,
          ),
        );
        return;
      }
      if (parsed.positional[0] === 'revoke' || subcommand === 'revoke') {
        const id = typeof parsed.flags.get('id') === 'string' ? parsed.flags.get('id') : null;
        const code = id ? null : parsed.positional[1] || parsed.positional[0];
        console.log(JSON.stringify(revokeInvite(db, { id, code }), null, 2));
        return;
      }
      throw new InputError(usage());
    }
    if (command === 'sessions' || command === 'session') {
      const parsed = parse([subcommand, ...rest].filter((value) => value !== undefined));
      if ((parsed.positional[0] ?? subcommand) !== 'revoke') throw new InputError(usage());
      const reference =
        (typeof parsed.flags.get('user') === 'string' && parsed.flags.get('user')) ||
        parsed.positional[1];
      if (!reference) throw new InputError('Provide a username or user ID');
      console.log(JSON.stringify(revokeUserSessions(db, reference), null, 2));
      return;
    }
    if (command === 'resolve') {
      console.log(JSON.stringify(resolveUser(db, subcommand), null, 2));
      return;
    }
    throw new InputError(usage());
  } finally {
    db.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
