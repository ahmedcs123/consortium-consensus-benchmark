// Waits until a generated Besu QBFT network is ready: every node answers RPC, sees all N validators,
// has N-1 peers, and the chain is producing blocks. Prints the time it took (readiness time is logged).
// Usage: node scripts/check-network.mjs [--net network/qbft-4] [--timeout 600]
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const besuDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const net = resolve(besuDir, arg('net', 'network/qbft-4'));
const meta = JSON.parse(readFileSync(join(net, 'network.json'), 'utf8'));
const TIMEOUT_S = Number(arg('timeout', '600'));
const urls = process.env.IN_NETWORK ? meta.rpcInNetwork : meta.rpcHost;

async function rpc(url, method, params = []) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: ctrl.signal,
    });
    const j = await res.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  } finally { clearTimeout(t); }
}

async function nodeState(url) {
  const [bn, peers, vals] = await Promise.all([
    rpc(url, 'eth_blockNumber'), rpc(url, 'net_peerCount'), rpc(url, 'qbft_getValidatorsByBlockNumber', ['latest']),
  ]);
  return { block: parseInt(bn, 16), peers: parseInt(peers, 16), validators: vals.length };
}

const start = Date.now();
let last = '';
for (;;) {
  const states = await Promise.all(urls.map((u) => nodeState(u).catch((e) => ({ error: e.message }))));
  const ok = states.every((s) => !s.error && s.validators === meta.n && s.peers >= meta.n - 1 && s.block >= 2);
  const line = states.map((s, i) => (s.error ? `${i + 1}:down` : `${i + 1}:b${s.block}/p${s.peers}/v${s.validators}`)).join(' ');
  if (line !== last) { console.log(`[${((Date.now() - start) / 1000).toFixed(0)}s] ${line}`); last = line; }
  if (ok) {
    console.log(`NETWORK OK: qbft N=${meta.n}, ready after ${((Date.now() - start) / 1000).toFixed(1)} s`);
    process.exit(0);
  }
  if ((Date.now() - start) / 1000 > TIMEOUT_S) { console.error(`NETWORK NOT READY after ${TIMEOUT_S} s`); process.exit(1); }
  await new Promise((r) => setTimeout(r, 3000));
}
