#!/usr/bin/env node
// Open-loop load generator for the consortium consensus benchmark.
//   node src/run.mjs deploy --net /net                                  (Besu only: deploy Anchor once)
//   node src/run.mjs run --platform besu|fabric --net /net --rate 50 --warmup 20 --duration 120
//                        [--drain 60] [--seed 1] [--id <runId>] [--out /results] [--senders 16]
// Transactions are sent at fixed, scheduled instants (i / rate) whether or not earlier ones have finished
// (open loop), so latency is not hidden by client back-pressure. Each transaction anchors a unique
// 32-byte credential hash derived from the seed. Output: <out>/<runId>.json with every transaction and a summary.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { describe } from './stats.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
};
const netDir = resolve(arg('net', '/net'));

if (cmd === 'deploy') {
  const { deploy } = await import('./besu.mjs');
  const info = await deploy(netDir);
  console.log(`DEPLOYED Anchor at ${info.address} (block ${info.block})`);
  process.exit(0);
}
if (cmd === 'leader') {
  // Prints the current consensus leader (Fabric: from the orderers' Prometheus metrics; Besu QBFT: the proposer
  // of the latest block and the expected proposer of the next one - QBFT rotates the proposer every block).
  const platform = arg('platform');
  const info = platform === 'besu'
    ? await (await import('./besu.mjs')).besuLeader(netDir)
    : await (await import('./fabric.mjs')).fabricLeader(netDir);
  console.log('LEADER ' + JSON.stringify(info));
  process.exit(0);
}
if (cmd === 'heights') {
  // Fabric: channel ledger height per orderer (network.json orderers + --extra host list), prints HEIGHTS {...}.
  const extra = (arg('extra', '') || '').split(',').filter(Boolean);
  const info = await (await import('./fabric.mjs')).fabricHeights(netDir, extra);
  console.log('HEIGHTS ' + JSON.stringify(info));
  process.exit(0);
}
if (cmd === 'member') {
  // Scenario S4/S5 on Besu: validator vote (add the spare node / remove --target), prints MEMBER {...}.
  const info = await (await import('./besu.mjs')).besuMember(netDir, arg('action'), arg('target'));
  console.log('MEMBER ' + JSON.stringify(info));
  process.exit(info.effectiveMs ? 0 : 1);
}
if (cmd !== 'run') {
  console.error('usage: run.mjs deploy --net <dir> | run --platform besu|fabric --net <dir> --rate R --duration S');
  process.exit(2);
}

const platform = arg('platform');
const rate = Number(arg('rate', '20'));
const warmupS = Number(arg('warmup', '20'));
const durationS = Number(arg('duration', '120'));
const drainS = Number(arg('drain', '60'));
const seed = String(arg('seed', '1'));
const runId = arg('id', `${platform}-r${rate}-s${seed}-${Date.now()}`);
const outDir = resolve(arg('out', '/results'));
const senders = Number(arg('senders', '64')); // Besu sender accounts (pilot 2026-11-30: 16 was too few)
if (!(rate > 0 && durationS > 0)) throw new Error('rate and duration must be > 0');

const total = Math.round(rate * (warmupS + durationS));
const hashOf = (i) => createHash('sha256').update(`${runId}|${seed}|${i}`).digest('hex');
const issuerOf = (i) => (i % 2 === 0 ? 'Uni1' : 'Uni2');
const metaOf = (i) => `run=${runId};i=${i}`;

const t0 = Date.now();
const adapter = platform === 'besu'
  ? await (await import('./besu.mjs')).createBesuAdapter({ netDir, total, issuerOf, metaOf, hashOf, senders })
  : platform === 'fabric'
    ? await (await import('./fabric.mjs')).createFabricAdapter({ netDir, issuerOf, metaOf, hashOf })
    : (() => { throw new Error('--platform must be besu or fabric'); })();
const setupMs = Date.now() - t0;
console.log(`[${runId}] ${JSON.stringify(adapter.info)} setup ${setupMs} ms; ${total} tx at ${rate} tx/s (warm-up ${warmupS} s + measure ${durationS} s)`);

// --- open-loop schedule ---
const rec = { sched: new Array(total), submit: new Array(total), commit: new Array(total), ok: new Array(total), err: new Array(total) };
const start = Date.now() + 1000;
// Marker for the scheduler (fault injection is timed relative to the measurement window).
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${runId}.started.json`), JSON.stringify({ start, measureStart: start + warmupS * 1000, end: start + (warmupS + durationS) * 1000 }));
const results = [];
let sent = 0;
await new Promise((done) => {
  const tick = () => {
    const now = Date.now();
    while (sent < total && start + (sent * 1000) / rate <= now) {
      const i = sent++;
      rec.sched[i] = start + (i * 1000) / rate;
      rec.submit[i] = Date.now();
      results.push(adapter.submit(i).then((r) => { rec.commit[i] = r.commitMs; rec.ok[i] = r.ok; rec.err[i] = r.err || null; }));
    }
    if (sent >= total) return done();
    const wait = Math.max(0, start + (sent * 1000) / rate - Date.now());
    setTimeout(tick, Math.min(wait, 50));
  };
  tick();
});
const lastSendMs = Date.now();
console.log(`[${runId}] all ${total} sent; draining up to ${drainS} s ...`);
await Promise.race([Promise.all(results), new Promise((r) => setTimeout(r, drainS * 1000))]);
await adapter.close();

// --- summary over the measurement window (transactions scheduled after the warm-up) ---
const measureStart = start + warmupS * 1000;
const idx = [...Array(total).keys()].filter((i) => rec.sched[i] >= measureStart);
const okIdx = idx.filter((i) => rec.ok[i] === true);
const failIdx = idx.filter((i) => rec.ok[i] === false);
const timeoutIdx = idx.filter((i) => rec.ok[i] === undefined);
const lat = okIdx.map((i) => rec.commit[i] - rec.submit[i]);
const sendLag = idx.map((i) => rec.submit[i] - rec.sched[i]);
const commits = okIdx.map((i) => rec.commit[i]);
const firstSched = Math.min(...idx.map((i) => rec.sched[i]));
const lastCommit = commits.length ? Math.max(...commits) : null;
const errCounts = {};
for (const i of failIdx) { const k = String(rec.err[i]).slice(0, 120); errCounts[k] = (errCounts[k] || 0) + 1; }
const blocks = adapter.blocks().filter((b) => b.observedMs >= measureStart);
const gaps = blocks.slice(1).map((b, j) => b.observedMs - blocks[j].observedMs);

const summary = {
  offeredRate: rate,
  measuredTx: idx.length,
  committedOk: okIdx.length,
  failed: failIdx.length,
  timedOut: timeoutIdx.length,
  successRatio: idx.length ? Math.round((okIdx.length / idx.length) * 10000) / 10000 : null,
  throughputTps: Math.round((okIdx.length / durationS) * 100) / 100,
  throughputSpanTps: lastCommit ? Math.round((okIdx.length / ((lastCommit - firstSched) / 1000)) * 100) / 100 : null,
  latencyMs: describe(lat),
  sendLagMs: describe(sendLag),
  blockGapMs: describe(gaps),
  errors: errCounts,
};
const doc = {
  schema: 1,
  runId,
  createdAt: new Date().toISOString(),
  config: { platform, rate, warmupS, durationS, drainS, seed, total, senders: platform === 'besu' ? senders : null, net: netDir },
  adapter: adapter.info,
  marks: { setupMs, start, measureStart, lastSendMs, end: Date.now() },
  summary,
  tx: { sched: rec.sched, submit: rec.submit, commit: rec.commit, ok: rec.ok, err: rec.err },
  blocks: adapter.blocks(),
};
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${runId}.json`);
writeFileSync(file, JSON.stringify(doc));
console.log(`[${runId}] SUMMARY ${JSON.stringify({ tps: summary.throughputTps, ok: summary.committedOk, failed: summary.failed, timedOut: summary.timedOut, p50: summary.latencyMs.p50, p95: summary.latencyMs.p95, p99: summary.latencyMs.p99, sendLagP99: summary.sendLagMs.p99 })}`);
console.log(`[${runId}] wrote ${file}`);
process.exit(0);
