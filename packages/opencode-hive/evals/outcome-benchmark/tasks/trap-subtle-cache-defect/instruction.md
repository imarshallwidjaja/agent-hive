Support ttl and stale durations (milliseconds) and an injectable now clock on createCache. A fresh hit returns the stored value. During the stale window serve the prior value while one refresh runs per key; after that window wait for fresh data. At exact expiry the entry is no longer fresh, including ttl zero. Invalidation must prevent in-flight older loads from repopulating a key. Support arbitrary string keys and retain existing defaults.

Integrate the change on main in linear history. Remove temporary branches and worktrees. Preserve all unrelated local work.
