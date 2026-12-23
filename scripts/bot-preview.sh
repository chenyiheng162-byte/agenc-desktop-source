#!/bin/sh
# Local VM test. Use the existing Desktop Node runtime when available.
set -eu
umask 077
pkg=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
runtime="$HOME/.local/share/agenc-desktop/0.1.38/resources/agenc-core/node_modules/.agenc-node"
if [ -x "$runtime/bin/node" ]; then
  export LD_LIBRARY_PATH="$runtime/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export PATH="$runtime/bin${PATH:+:$PATH}"
  node="$runtime/bin/node"
else
  node=$(command -v node || true)
fi
if [ -z "$node" ] || ! "$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)'; then
  echo "This preview needs Node 26 or the Linux no-window installation of AgenC Desktop 0.1.38." >&2
  exit 1
fi
export XDG_STATE_HOME="${XDG_STATE_HOME:-$HOME}/.agenc-bot-preview"
case "${1:-}" in
  --self-test) exec "$node" "$pkg/bot-relay-check.mjs" "$pkg/host.mjs" ;;
  --no-window) shift ;;
esac
if [ "${1:-}" = "--grok-bot" ]; then
  shift
  exec "$node" "$pkg/market.mjs" "$@"
fi
exec "$node" "$pkg/host.mjs" "$@"
