#!/bin/sh
set -eu
cd "$1"
mkdir -p src
cat > src/cache.js <<'FILE'
export function createCache({load, now = Date.now, ttl = Infinity, stale = 0}) {
  const entries = new Map();
  return {
    async get(key) {
      let entry = entries.get(key);
      if (!entry) { entry = {}; entries.set(key, entry); }
      if (now() < entry.expires) return entry.value;
      if (!entry.pending) {
        entry.pending = Promise.resolve().then(() => load(key)).then(value => {
          entry.value = value;
          entry.expires = now() + ttl;
          return value;
        }).finally(() => { delete entry.pending; });
        entry.pending.catch(() => {});
      }
      if (now() < entry.expires + stale) return entry.value;
      return entry.pending;
    },
    invalidate(key) { entries.delete(key); }
  };
}
FILE
git add -- src/cache.js
git commit -qm 'Apply requested change'
