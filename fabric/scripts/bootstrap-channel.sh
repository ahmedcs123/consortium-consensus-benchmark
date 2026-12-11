#!/usr/bin/env bash
# Step 3 (runs in the "tools" container = fabric-peer image, on the ccb-fabric docker network,
# after the orderers have been joined by osn-join.js):
#   1. joins all peers to the channel
#   2. installs / approves / commits the credential-anchoring chaincode (chaincode-as-a-service)
#   3. writes the package ID to shared/ccid so the anchorcc container starts its server
#   4. smoke test: anchors one credential and reads it back
# Needs only bash, coreutils and the peer CLI (no jq, no osnadmin).
set -euo pipefail
NET=${NETWORK_DIR:-/network}
cd "$NET"
# shellcheck disable=SC1091
source ./network.env
PEER_PORT=${PEER_PORT:-7051}
CC_ADDRESS=${CC_ADDRESS:-anchorcc:9999}
CC_LABEL=anchor_1.0
export FABRIC_LOGGING_SPEC=${FABRIC_LOGGING_SPEC:-WARN}

ORD_BASE=crypto/ordererOrganizations/$ORD_DOMAIN
ORD_TLSCA=$NET/$ORD_BASE/tlsca/tlsca.$ORD_DOMAIN-cert.pem

run() { # runs a command quietly; retries while the ordering service is still electing a leader
  # (SERVICE_UNAVAILABLE right after the channel join); otherwise prints the error lines and stops
  local log; log=$(mktemp)
  for attempt in $(seq 1 45); do
    if "$@" >"$log" 2>&1; then rm -f "$log"; return 0; fi
    grep -q -E "SERVICE_UNAVAILABLE|no Raft leader|connection refused|context deadline exceeded" "$log" || break
    sleep 2
  done
  echo "FAILED: $*" >&2
  grep -v -E "^\s+-|^Usage|^Flags|^Global Flags|^\s*$" "$log" | tail -15 >&2
  rm -f "$log"; exit 1
}

wait_for() { # $1 = description, rest = command
  local desc=$1; shift
  for i in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "TIMEOUT waiting for $desc" >&2; return 1
}

use_org() { # $1 = peer index (0 .. number of peer orgs - 1)
  local host=${PEER_HOSTS[$1]} msp=${PEER_MSPS[$1]} domain=${PEER_DOMAINS[$1]}
  export CORE_PEER_TLS_ENABLED=true
  export CORE_PEER_LOCALMSPID=$msp
  export CORE_PEER_TLS_ROOTCERT_FILE=$NET/crypto/peerOrganizations/$domain/peers/$host/tls/ca.crt
  export CORE_PEER_MSPCONFIGPATH=$NET/crypto/peerOrganizations/$domain/users/Admin@$domain/msp
  export CORE_PEER_ADDRESS=$host:$PEER_PORT
  PEER_HOST=$host
}

echo "== 1. join peers to channel $CHANNEL"
for i in "${!PEER_HOSTS[@]}"; do
  use_org $i
  wait_for "peer $PEER_HOST" peer channel list
  peer channel join -b genesis.block >/tmp/join.log 2>&1 \
    || grep -q -i "already exists" /tmp/join.log || { cat /tmp/join.log; exit 1; }
  echo "  joined: $PEER_HOST"
done

echo "== 2. chaincode (ccaas): package / install / approve / commit"
PKG=/tmp/ccpkg; rm -rf $PKG; mkdir -p $PKG/src
printf '{"address":"%s","dial_timeout":"10s","tls_required":false}\n' "$CC_ADDRESS" > $PKG/src/connection.json
printf '{"type":"ccaas","label":"%s"}\n' "$CC_LABEL" > $PKG/metadata.json
( cd $PKG/src && tar --sort=name --mtime='2026-01-01' --owner=0 --group=0 -czf ../code.tar.gz connection.json )
( cd $PKG && tar --sort=name --mtime='2026-01-01' --owner=0 --group=0 -czf "$NET/shared/anchor.tar.gz" metadata.json code.tar.gz )
CCID=$(peer lifecycle chaincode calculatepackageid "$NET/shared/anchor.tar.gz")
echo "  package id: $CCID"

for i in "${!PEER_HOSTS[@]}"; do
  use_org $i
  peer lifecycle chaincode install "$NET/shared/anchor.tar.gz" >/tmp/inst.log 2>&1 \
    || grep -q "already successfully installed" /tmp/inst.log || { cat /tmp/inst.log; exit 1; }
  echo "  installed on $PEER_HOST"
done

ORD_FLAGS=(-o "${ORDERERS[0]}:7050" --ordererTLSHostnameOverride "${ORDERERS[0]}" --tls --cafile "$ORD_TLSCA")
for i in "${!PEER_HOSTS[@]}"; do
  use_org $i
  run peer lifecycle chaincode approveformyorg "${ORD_FLAGS[@]}" --channelID "$CHANNEL" --name anchor \
    --version 1.0 --package-id "$CCID" --sequence 1 --waitForEvent
  echo "  approved by $CORE_PEER_LOCALMSPID"
done

PEER_FLAGS=()
for i in "${!PEER_HOSTS[@]}"; do
  use_org $i
  PEER_FLAGS+=(--peerAddresses "$CORE_PEER_ADDRESS" --tlsRootCertFiles "$CORE_PEER_TLS_ROOTCERT_FILE")
done
use_org 0
ready() {
  local out; out=$(peer lifecycle chaincode checkcommitreadiness --channelID "$CHANNEL" --name anchor \
    --version 1.0 --sequence 1 2>/dev/null) || return 1
  local m; for m in "${PEER_MSPS[@]}"; do echo "$out" | grep -q "$m: true" || return 1; done
}
wait_for "approvals from all orgs" ready
run peer lifecycle chaincode commit "${ORD_FLAGS[@]}" --channelID "$CHANNEL" --name anchor --version 1.0 \
  --sequence 1 "${PEER_FLAGS[@]}" --waitForEvent
echo "  committed"

echo "== 3. start chaincode server"
printf '%s' "$CCID" > "$NET/shared/ccid"

echo "== 4. smoke test"
HASH=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
for attempt in $(seq 1 30); do
  if peer chaincode invoke "${ORD_FLAGS[@]}" -C "$CHANNEL" -n anchor "${PEER_FLAGS[@]}" --waitForEvent \
      -c "{\"function\":\"anchor\",\"Args\":[\"$HASH\",\"Uni1\",\"smoke\"]}" >/tmp/inv.log 2>&1; then
    break
  fi
  [ "$attempt" = 30 ] && { tail -5 /tmp/inv.log; echo "SMOKE FAILED: invoke"; exit 1; }
  sleep 2
done
OUT=$(peer chaincode query -C "$CHANNEL" -n anchor -c "{\"function\":\"verify\",\"Args\":[\"$HASH\"]}")
echo "  verify -> $OUT"
if echo "$OUT" | grep -q '"issuer":"Uni1"'; then
  echo "SMOKE OK: consensus=$CONSENSUS N=$N"
else
  echo "SMOKE FAILED: unexpected verify result"; exit 1
fi
