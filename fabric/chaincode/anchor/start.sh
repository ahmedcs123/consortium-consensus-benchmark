#!/bin/sh
# Waits until bootstrap-channel.sh writes the chaincode package ID, then starts the chaincode server.
set -e
CCID_FILE=${CCID_FILE:-/shared/ccid}
echo "waiting for chaincode package ID in $CCID_FILE ..."
while [ ! -s "$CCID_FILE" ]; do sleep 1; done
CHAINCODE_ID=$(cat "$CCID_FILE")
echo "starting chaincode server id=$CHAINCODE_ID addr=$CHAINCODE_SERVER_ADDRESS"
exec npx fabric-chaincode-node server --chaincode-address="$CHAINCODE_SERVER_ADDRESS" --chaincode-id="$CHAINCODE_ID"
