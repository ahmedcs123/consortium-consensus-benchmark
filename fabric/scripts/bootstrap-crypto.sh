#!/usr/bin/env bash
# Optional step (needs the Fabric cryptogen and configtxgen binaries on PATH): creates the crypto
# material and channel genesis block for a folder written by gen-network.js. Wipes old crypto first.
# On the laptop you normally do NOT need this: ready-made folders are in fabric/network/prebuilt/.
set -euo pipefail
NET=${NETWORK_DIR:-$(pwd)}
cd "$NET"
# shellcheck disable=SC1091
source ./network.env
rm -rf crypto genesis.block shared/ccid shared/anchor.tar.gz
cryptogen generate --config=crypto-config.yaml --output=crypto >/dev/null
echo "crypto material created"
# configtxgen resolves relative paths against the folder of configtx.yaml
FABRIC_CFG_PATH="$NET" configtxgen -profile AnchorChannel -channelID "$CHANNEL" -outputBlock genesis.block 2>/dev/null
echo "genesis block for channel '$CHANNEL' created ($(stat -c%s genesis.block) bytes)"
