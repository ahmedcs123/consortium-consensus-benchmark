#!/usr/bin/env bash
# Builds the ready-made network folders for the pilot (run where the Fabric 3.1.4 binaries are on PATH):
#   fabric/network/prebuilt/{bft,raft}-{4,7,10}
# Each folder holds compose file, configtx, crypto material and genesis block, so the laptop only
# needs the orderer/peer images to run it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
for c in bft raft; do
  for n in 4 7 10; do
    out="$HERE/../network/prebuilt/$c-$n"
    rm -rf "$out"
    node "$HERE/gen-network.js" --consensus "$c" --n "$n" --out "$out" >/dev/null
    NETWORK_DIR="$out" bash "$HERE/bootstrap-crypto.sh" | tail -1 | sed "s#^#$c-$n: #"
  done
done
