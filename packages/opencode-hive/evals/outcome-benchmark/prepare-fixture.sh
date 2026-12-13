#!/bin/sh
set -eu
config=$1
id=$(basename "$(dirname "$config")")
value() { node -p "require(process.argv[1]).fixture.$1" "$config"; }
parent=$(value parent)
repo=$(mktemp -d)
git -C "$repo" init -q -b main
git -C "$repo" fetch -q --no-tags --depth 1 "$(value repository)" "$parent"
test "$(git -C "$repo" rev-parse FETCH_HEAD)" = "$parent"

# Export the index into a new repo: neither a remote nor a parent object is retained.
seed=$(mktemp -d)
git -C "$repo" read-tree FETCH_HEAD
# Drop the upstream entries the task lists: files the credential scan would reject, and submodule links without content.
for path in $(node -p "(require(process.argv[1]).fixture.remove ?? []).join('\n')" "$config"); do
  git -C "$repo" rm -q --cached -- "$path"
done
git -C "$repo" checkout-index -a --prefix="$seed/"
cd "$seed"
git init -q -b main
git config user.name Benchmark
git config user.email benchmark@example.invalid
git add -f .
test "$(git write-tree)" = "$(git -C "$repo" write-tree)"
GIT_AUTHOR_DATE=2000-01-01T00:00:00Z GIT_COMMITTER_DATE=2000-01-01T00:00:00Z git commit -qm 'Seed checkout'
printf '\n/node_modules\n**/node_modules\n' >> .git/info/exclude
mkdir -p /opt/fixtures-seeds
tar --sort=name --mtime=@946684800 --owner=0 --group=0 -cf "/opt/fixtures-seeds/$id.tar" .
export PATH=/opt/fixtures/tools/node_modules/.bin:$PATH
case "$(value manager)" in
  bun) bun install --frozen-lockfile ;;
  npm) npm ci --no-audit --no-fund ;;
  pnpm) pnpm --filter @valibot/to-json-schema install --frozen-lockfile --config.enableGlobalVirtualStore=false ;;
  *) exit 1 ;;
esac
# Keep pnpm's package-level links at the same relative depth as its virtual store.
find . -type d -name node_modules -prune -exec sh -ec '
  for path do
    dest=/opt/fixtures/'"$id"'/${path#./}
    mkdir -p "$(dirname "$dest")"
    mv "$path" "$dest"
  done
' sh {} +
cd /
rm -rf "$seed" "$repo"
