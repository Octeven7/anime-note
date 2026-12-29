import { DatabaseSync } from 'node:sqlite';
import { workerData, parentPort } from 'node:worker_threads';
import { runBackup, sourceIdentity } from './auto-backup.mjs';

const { source, identity, stop, job } = workerData;
function cancelled() {
  if (!identity || sourceIdentity(source) !== identity) throw Error('Backup source changed');
  return Atomics.load(stop, 0) !== 0;
}

// Never use openDatabase here. A backup must not create or migrate a source.
if (!cancelled()) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON');
    if (!cancelled()) await runBackup(db, job, cancelled);
  } finally {
    db.close();
  }
}
parentPort.postMessage(job.state);
