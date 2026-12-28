import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createSqliteStore } from './store.mjs';
import { createAppCore } from './app-core.mjs';

export {
  makePasswordHash,
  makePasswordHashAsync,
  verifyPassword,
  verifyPasswordAsync,
} from './app-core.mjs';

export function createApp(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolvedDnsLookup = options.dnsLookup !== undefined
    ? options.dnsLookup
    : (fetchImpl === fetch ? dnsLookup : null);
  return createAppCore({
    rootDir: dirname(import.meta.dirname),
    readFile,
    createSqliteStore,
    ...options,
    dnsLookup: resolvedDnsLookup,
  });
}
