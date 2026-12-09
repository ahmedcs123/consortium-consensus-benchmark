#!/usr/bin/env bash
# Scenario S4/S5 (runs in the "tools" container = fabric-peer image, from the network folder):
#   membership.sh add <via-orderer-host>          applies membership/add-orderer<N+1>.tx
#   membership.sh remove <K> <via-orderer-host>   applies membership/remove-orderer<K>.tx
# The update is signed and submitted by the orderer org admin (policy /Channel/Orderer/Admins), then the
# script waits until the new config block is delivered and saves it as membership/latest-config.block
# (the block a new orderer joins with). Prints epoch milliseconds of each step for the scheduler:
#   MEMBERSHIP submitted=<ms> committed=<ms> configBlock=<number>
# Needs only bash, coreutils and the peer CLI. Files under membership/ come from prebuild-membership.py.
set -euo pipefail
NET=${NETWORK_DIR:-/network}
cd "$NET"
# shellcheck disable=SC1091
source ./network.env
export FABRIC_LOGGING_SPEC=${FABRIC_LOGGING_SPEC:-WARN}
ACTION=${1:?add|remove}
if [ "$ACTION" = add ]; then TX=membership/add-orderer$((N + 1)).tx; VIA=${2:?via orderer}
else TX=membership/remove-orderer${2:?K}.tx; VIA=${3:?via orderer}; fi
[ -f "$TX" ] || { echo "FAILED: $TX missing (run prebuild-membership.py)"; exit 1; }

ORD_BASE=crypto/ordererOrganizations/$ORD_DOMAIN
ORD_TLSCA=$NET/$ORD_BASE/tlsca/tlsca.$ORD_DOMAIN-cert.pem
export CORE_PEER_TLS_ENABLED=true
export CORE_PEER_LOCALMSPID=OrdererMSP
export CORE_PEER_MSPCONFIGPATH=$NET/$ORD_BASE/users/Admin@$ORD_DOMAIN/msp
export CORE_PEER_TLS_ROOTCERT_FILE=$ORD_TLSCA
ORD_FLAGS=(-o "$VIA:7050" --ordererTLSHostnameOverride "$VIA" --tls --cafile "$ORD_TLSCA")
ms() { date +%s%3N; }

cfg_number() { # number of the latest config block as seen by the orderer
  FABRIC_LOGGING_SPEC=INFO peer channel fetch config /tmp/cfg.block -c "$CHANNEL" "${ORD_FLAGS[@]}" >/tmp/fetch.log 2>&1 || return 1
  grep -o -E "Retrieving last config block: [0-9]+" /tmp/fetch.log | grep -o -E "[0-9]+$"
}
BEFORE=$(cfg_number || echo -1)

T0=$(ms)
OK=0
for attempt in $(seq 1 10); do
  if peer channel update -f "$TX" -c "$CHANNEL" "${ORD_FLAGS[@]}" >/tmp/upd.log 2>&1; then OK=1; break; fi
  grep -q -E "SERVICE_UNAVAILABLE|connection refused|context deadline exceeded" /tmp/upd.log || break
  sleep 1
done
[ $OK = 1 ] || { grep -v -E "^\s*$" /tmp/upd.log | tail -8; echo "FAILED: channel update"; exit 1; }
T1=$(ms)
for i in $(seq 1 300); do
  NOW=$(cfg_number || echo -1)
  if [ "$NOW" -gt "$BEFORE" ]; then
    T2=$(ms)
    cp /tmp/cfg.block membership/latest-config.block
    echo "MEMBERSHIP action=$ACTION tx=$(basename "$TX") start=$T0 submitted=$T1 committed=$T2 configBlock=$NOW previousConfigBlock=$BEFORE"
    exit 0
  fi
  sleep 0.2
done
echo "FAILED: new config block not seen within 60 s"; exit 1
