import { watchlistOptions } from './watchlist-config.mjs';
import { openDatabase } from './database.mjs';
import { BangumiClient } from './bangumi.mjs';
import { createApp } from './app.mjs';
import { configureNetworkProxy } from './network-proxy.mjs';
import { loadRuntimeConfig } from './config.mjs';
const config = loadRuntimeConfig(process.env);
const port = Number(process.env.API_PORT || 3001);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid API_PORT');
configureNetworkProxy();
// Schema upgrades are offline only. A normal restart never migrates to v37.
const db = openDatabase(undefined, { allowWatchlists: true });
const server = createApp({
  db,
  client: new BangumiClient(),
  watchlistOptions: watchlistOptions(db, process.env),
  port,
  backupDirectory: process.env.PERSONAL_BACKUP_DIR,
  config,
});
server.on('error', (error) => {
  console.error(`API startup failed: ${error.message}`);
  db.close();
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () =>
  console.log(`API ready: http://127.0.0.1:${port}/api/health`),
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () =>
    server.close(() => {
      db.close();
      process.exit(0);
    }),
  );
