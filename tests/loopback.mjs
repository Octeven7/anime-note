import { randomInt } from 'node:crypto';
import { once } from 'node:events';

// OS-assigned ports can be on the Fetch blocked list. Bind directly in the
// dynamic range, building invite-mode configuration for the actual origin.
export async function listenLoopback(source, pick = () => randomInt(49152, 65536)) {
  for (let attempt = 1; ; attempt++) {
    const port = pick();
    const server = typeof source === 'function' ? source(port) : source;
    try {
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      return server;
    } catch (error) {
      if (attempt >= 32 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
}
