'use strict';
// Credential-anchoring chaincode (same logic as the Besu contract, kept minimal on purpose):
//   anchor(credHash, issuer, meta)  -> stores the record once; rejects duplicates
//   verify(credHash)                -> returns the record or throws if unknown
const { Contract } = require('fabric-contract-api');

class AnchorContract extends Contract {
  constructor() {
    super('anchor');
  }

  async anchor(ctx, credHash, issuer, meta) {
    if (!/^[0-9a-fA-F]{64}$/.test(credHash)) throw new Error('credHash must be 32 bytes hex');
    const existing = await ctx.stub.getState(credHash);
    if (existing && existing.length > 0) throw new Error(`AlreadyAnchored:${credHash}`);
    const ts = ctx.stub.getTxTimestamp();
    const rec = {
      issuer,
      meta,
      txId: ctx.stub.getTxID(),
      txTimeSec: Number(ts.seconds.low !== undefined ? ts.seconds.low : ts.seconds),
    };
    await ctx.stub.putState(credHash, Buffer.from(JSON.stringify(rec)));
    return JSON.stringify(rec);
  }

  async verify(ctx, credHash) {
    const v = await ctx.stub.getState(credHash);
    if (!v || v.length === 0) throw new Error(`NotFound:${credHash}`);
    return v.toString();
  }
}

module.exports.contracts = [AnchorContract];
