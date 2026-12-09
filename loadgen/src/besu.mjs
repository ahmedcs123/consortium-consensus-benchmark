// Besu QBFT adapter: pre-signed legacy transactions (gas price 0) calling Anchor.anchor(), sent round-robin
// to the validators' JSON-RPC; inclusion is observed by a block watcher on validator 1 (poll every 100 ms).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Wallet, Interface, Transaction, keccak256 } from 'ethers';

const artifactPath = new URL('../build/Anchor.json', import.meta.url);
const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
const iface = new Interface(artifact.abi);

let rpcId = 0;
export async function rpc(url, method, params = [], timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }), signal: ctrl.signal,
    });
    const j = await res.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.rpc = true; throw e; }
    return j.result;
  } finally { clearTimeout(t); }
}

function loadNet(netDir) {
  const meta = JSON.parse(readFileSync(join(netDir, 'network.json'), 'utf8'));
  const accounts = JSON.parse(readFileSync(join(netDir, 'accounts.json'), 'utf8')).accounts;
  const urls = process.env.RPC_URLS ? process.env.RPC_URLS.split(',')
    : (process.env.IN_NETWORK === '0' ? meta.rpcHost : meta.rpcInNetwork);
  return { meta, accounts, urls };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReceipt(url, hash, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await rpc(url, 'eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) return r;
    await sleep(500);
  }
  throw new Error(`no receipt for ${hash}`);
}

/** Deploys Anchor with account 0 and writes <net>/anchor-contract.json. */
export async function deploy(netDir) {
  const { meta, accounts, urls } = loadNet(netDir);
  const w = new Wallet(accounts[0].privateKey);
  const nonce = parseInt(await rpc(urls[0], 'eth_getTransactionCount', [w.address, 'pending']), 16);
  const signed = await w.signTransaction({
    type: 0, chainId: meta.chainId, nonce, gasPrice: 0, gasLimit: 3_000_000, data: artifact.bytecode, value: 0,
  });
  const hash = await rpc(urls[0], 'eth_sendRawTransaction', [signed]);
  const rcpt = await waitReceipt(urls[0], hash);
  if (rcpt.status !== '0x1') throw new Error(`deployment reverted (${hash})`);
  const info = {
    address: rcpt.contractAddress, txHash: hash, block: parseInt(rcpt.blockNumber, 16),
    deployer: w.address, bytecodeKeccak: keccak256(artifact.bytecode), compiler: artifact.compiler,
    deployedAt: new Date().toISOString(),
  };
  writeFileSync(join(netDir, 'anchor-contract.json'), JSON.stringify(info, null, 2) + '\n');
  return info;
}

export async function createBesuAdapter({ netDir, total, issuerOf, metaOf, hashOf, senders = 16, gasLimit = 0 }) {
  const { meta, accounts, urls } = loadNet(netDir);
  const cfile = join(netDir, 'anchor-contract.json');
  if (!existsSync(cfile)) throw new Error('contract not deployed: run "deploy" first');
  const contract = JSON.parse(readFileSync(cfile, 'utf8')).address;
  const k = Math.min(senders, accounts.length - 1);
  const wallets = accounts.slice(1, 1 + k).map((a) => new Wallet(a.privateKey));
  const nonces = await Promise.all(wallets.map(async (w) =>
    parseInt(await rpc(urls[0], 'eth_getTransactionCount', [w.address, 'pending']), 16)));

  // Gas limit: estimate one call and add 50 % head-room (same value for every transaction of the run).
  if (!gasLimit) {
    const data = iface.encodeFunctionData('anchor', ['0x' + 'ab'.repeat(32), 'Uni1', 'estimate']);
    const est = parseInt(await rpc(urls[0], 'eth_estimateGas', [{ from: wallets[0].address, to: contract, data }]), 16);
    gasLimit = Math.ceil(est * 1.5);
  }

  // Pre-sign every transaction before the clock starts, so client-side signing does not compete with the run.
  const signedTx = new Array(total);
  const txHash = new Array(total);
  for (let i = 0; i < total; i++) {
    const s = i % k;
    const data = iface.encodeFunctionData('anchor', ['0x' + hashOf(i), issuerOf(i), metaOf(i)]);
    signedTx[i] = await wallets[s].signTransaction({
      type: 0, chainId: meta.chainId, nonce: nonces[s]++, gasPrice: 0, gasLimit, to: contract, data, value: 0,
    });
    txHash[i] = Transaction.from(signedTx[i]).hash;
  }

  const pending = new Map(); // tx hash -> { resolve }
  const downUntil = urls.map(() => 0);
  let failovers = 0;
  let running = true;
  let receiptsByBlock = true; // eth_getBlockReceipts; falls back to per-transaction receipts if unsupported
  const watchUrl = urls[0];
  let next = parseInt(await rpc(watchUrl, 'eth_blockNumber'), 16) + 1;
  const blocks = []; // { number, observedMs, txCount, timestamp }

  async function processBlock(n) {
    const b = await rpc(watchUrl, 'eth_getBlockByNumber', ['0x' + n.toString(16), false]);
    if (!b) return false;
    const observedMs = Date.now();
    blocks.push({ number: n, observedMs, txCount: b.transactions.length, timestamp: parseInt(b.timestamp, 16) });
    const ours = b.transactions.filter((h) => pending.has(h));
    if (!ours.length) return true;
    let status = new Map();
    if (receiptsByBlock) {
      try {
        const rs = await rpc(watchUrl, 'eth_getBlockReceipts', ['0x' + n.toString(16)]);
        for (const r of rs) status.set(r.transactionHash, r.status === '0x1');
      } catch (e) {
        receiptsByBlock = false;
      }
    }
    if (!receiptsByBlock) {
      await Promise.all(ours.map(async (h) => {
        const r = await rpc(watchUrl, 'eth_getTransactionReceipt', [h]);
        status.set(h, r && r.status === '0x1');
      }));
    }
    for (const h of ours) {
      const p = pending.get(h);
      pending.delete(h);
      p.resolve({ ok: status.get(h) === true, commitMs: observedMs, block: n, err: status.get(h) ? null : 'reverted' });
    }
    return true;
  }

  const watcher = (async () => {
    while (running) {
      try {
        const head = parseInt(await rpc(watchUrl, 'eth_blockNumber'), 16);
        while (next <= head) { if (await processBlock(next)) next++; else break; }
      } catch { /* transient RPC error: retry on next tick */ }
      await sleep(100);
    }
  })();

  return {
    info: { platform: 'besu', consensus: 'qbft', n: meta.n, contract, gasLimit, senders: k, endpoints: urls.length, watcher: watchUrl, clientFailover: true },
    async submit(i) {
      // A client knows all validator endpoints: if its endpoint does not answer (e.g. that validator crashed in a
      // fault scenario) it fails over to the next one; an endpoint that failed is skipped for 10 s.
      const h = txHash[i];
      const done = new Promise((resolve) => pending.set(h, { resolve }));
      let lastErr = null;
      for (let a = 0; a < urls.length; a++) {
        const u = (i + a) % urls.length;
        if (downUntil[u] > Date.now() && a < urls.length - 1) continue;
        try {
          await rpc(urls[u], 'eth_sendRawTransaction', [signedTx[i]], 4000);
          if (a > 0) failovers++;
          return done;
        } catch (e) {
          lastErr = e;
          if (/already known|known transaction|AlreadyKnown/i.test(e.message)) return done; // accepted earlier
          // e.rpc marks a JSON-RPC error answer from the node (a rejection): do not resend elsewhere.
          // Anything else (connection refused, DNS failure, timeout/abort - note an AbortError also has a numeric
          // .code, so .code cannot be used to tell them apart) means the endpoint is unreachable: skip it for 30 s.
          // A node that is temporarily resyncing rejects with "Initial sync is still in progress": that is the
          // node's state, not the transaction's, so it is treated like an unreachable endpoint (pilot-3c: one such
          // rejection left a nonce gap that blocked the sender for the rest of the run).
          if (!e.rpc || /initial sync/i.test(e.message)) downUntil[u] = Date.now() + 30000;
          else break;
        }
      }
      pending.delete(h);
      return { ok: false, commitMs: null, err: `send: ${lastErr ? lastErr.message : 'no endpoint'}` };
    },
    failovers: () => failovers,
    pendingCount: () => pending.size,
    blocks: () => blocks,
    async close() { running = false; await watcher; },
  };
}

/** QBFT rotates the proposer every block (round robin over the sorted validator list). Returns the proposer of the
 *  latest block and the expected proposer of the next block, mapped to container names. */
export async function besuLeader(netDir) {
  const { meta, urls } = loadNet(netDir);
  for (const url of urls) {
    try {
      const b = await rpc(url, 'eth_getBlockByNumber', ['latest', false], 4000);
      const vals = (await rpc(url, 'qbft_getValidatorsByBlockNumber', ['latest'], 4000)).map((v) => v.toLowerCase());
      const sorted = [...vals].sort();
      const last = b.miner.toLowerCase();
      const next = sorted[(sorted.indexOf(last) + 1) % sorted.length];
      const toContainer = (addr) => {
        const k = meta.validators.findIndex((v) => v.toLowerCase().replace(/^0x/, '') === addr.replace(/^0x/, ''));
        if (k < 0 && meta.spare && meta.spare.address.replace(/^0x/, '') === addr.replace(/^0x/, '')) return meta.spare.container;
        return k >= 0 ? meta.containers[k] : null;
      };
      return { platform: 'besu', block: parseInt(b.number, 16), lastProposer: toContainer(last), nextProposer: toContainer(next), queried: url };
    } catch { /* try the next endpoint */ }
  }
  throw new Error('no Besu endpoint answered');
}

/** Scenario S4/S5: QBFT validator voting. Every current validator votes (qbft_proposeValidatorVote) to add the
 *  spare node (S4) or to remove `target` (S5); a vote takes effect when more than half of the validators have put
 *  it into blocks they proposed. Waits until qbft_getValidatorsByBlockNumber('latest') shows the change, then
 *  discards the pending votes. Times are epoch ms. */
export async function besuMember(netDir, action, target) {
  const { meta, urls } = loadNet(netDir);
  const strip = (a) => a.toLowerCase().replace(/^0x/, '');
  let address;
  if (action === 'add') address = meta.spare.address;
  else {
    const k = meta.containers.indexOf(target);
    if (k < 0) throw new Error(`unknown validator container ${target}`);
    address = meta.validators[k].startsWith('0x') ? meta.validators[k] : `0x${meta.validators[k]}`;
  }
  address = address.toLowerCase();
  const add = action === 'add';
  const watch = urls.find((u, k) => meta.containers[k] !== target) || urls[0];
  const before = (await rpc(watch, 'qbft_getValidatorsByBlockNumber', ['latest'], 5000)).map(strip);
  const startMs = Date.now();
  const votes = await Promise.all(urls.map(async (u, k) => {
    try { const r = await rpc(u, 'qbft_proposeValidatorVote', [address, add], 5000); return { node: meta.containers[k], ok: r === true }; }
    catch (e) { return { node: meta.containers[k], ok: false, err: e.message }; }
  }));
  const votedMs = Date.now();
  let effectiveMs = null, block = null, after = before;
  while (Date.now() - startMs < 300000) {
    try {
      const b = await rpc(watch, 'eth_getBlockByNumber', ['latest', false], 5000);
      after = (await rpc(watch, 'qbft_getValidatorsByBlockNumber', [b.number], 5000)).map(strip);
      if (add ? after.includes(strip(address)) : !after.includes(strip(address))) {
        effectiveMs = Date.now(); block = parseInt(b.number, 16); break;
      }
    } catch { /* keep polling */ }
    await sleep(200);
  }
  await Promise.all(urls.map((u) => rpc(u, 'qbft_discardValidatorVote', [address], 5000).catch(() => null)));
  return {
    platform: 'besu', action, address, target: add ? meta.spare.container : target,
    startMs, votedMs, effectiveMs, effectiveBlock: block, votes,
    validatorsBefore: before.length, validatorsAfter: after.length,
  };
}
