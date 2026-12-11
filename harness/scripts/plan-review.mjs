#!/usr/bin/env node
// Generates the plans of the post-review experiments (docs/PREREGISTRATION_ADDENDUM_review.md), 2026-12-10.
//   node harness/scripts/plan-review.mjs          -> harness/plans/review/R1-pernode-cpu.json, R2-timeouts.json, R3-matched-rate.json,
//                                                    R4-peer-per-member.json
// Never overwrites an existing plan file. Uses run.variant (see run-schedule.mjs) to select separate network folders,
// so the networks of the main experiment are not touched.
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const OUT = join(ROOT, 'harness', 'plans', 'review');
const SEED = 20261210;
const LADDER = [5, 10, 20, 30, 40];

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle(arr, seed) { const r = rng(seed); const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const pad = (k) => String(k).padStart(2, '0');

// R1 (reviewer comment 1): QBFT with a FIXED 0.65 core per validator (the N = 10 value of the main design) at
// N = 4 and 7, W0; three capacity sweeps per N (median, as in D2). N = 10 is identical to the main experiment.
const r1groups = [];
for (const n of [4, 7]) for (const s of [1, 2, 3]) {
  const g = `besu-qbft-${n}-pn065-W0-s${s}`;
  r1groups.push(LADDER.map((rate) => ({ id: `r1-besu-qbft-${n}-pn065-W0-s${s}-r${rate}`, platform: 'besu', consensus: 'qbft', n,
    variant: 'pn065', genArgs: ['--cpus', '0.65'], net: 'W0', scenario: 'S0', rate, seed: s, sweepGroup: g })));
}
const R1 = { name: 'R1-pernode-cpu', note: 'Review E1: QBFT capacity with a fixed 0.65 core per validator, N = 4 and 7, W0, 3 sweeps each; cell order randomised, rates ascending.',
  defaults: { warmup: 60, duration: 90, drain: 30, seed: 1, autoRepeat: 2 }, runs: shuffle(r1groups, SEED).flat() };

// R2 (reviewer comment 2): shorter failover timeouts, N = 7, W1, 10 runs per cell, same offered rates as Phase 2.
// Fabric Raft: ElectionTick 4 (2 s instead of 5 s); Fabric SmartBFT: RequestComplainTimeout 5 s, ViewChangeTimeout 5 s
// (instead of 20 s); Besu QBFT: request timeout 5 s (instead of 10 s). Leader crash for Fabric, validator crash for QBFT.
const r2 = [];
for (let k = 1; k <= 10; k++) {
  r2.push({ id: `r2-fabric-raft-7-tuned-W1-S2-k${pad(k)}`, platform: 'fabric', consensus: 'raft', n: 7, variant: 'tuned', net: 'W1', scenario: 'S2', rate: 28, seed: k });
  r2.push({ id: `r2-fabric-bft-7-tuned-W1-S2-k${pad(k)}`, platform: 'fabric', consensus: 'bft', n: 7, variant: 'tuned', net: 'W1', scenario: 'S2', rate: 21, seed: k });
  r2.push({ id: `r2-besu-qbft-7-rt5-W1-S1-k${pad(k)}`, platform: 'besu', consensus: 'qbft', n: 7, variant: 'rt5', genArgs: ['--request-timeout', '5'], net: 'W1', scenario: 'S1', rate: 7, seed: k });
}
const R2 = { name: 'R2-timeouts', note: 'Review E2: failover with shorter timeouts, N = 7, W1, 10 runs per cell, randomised.',
  defaults: { warmup: 60, duration: 120, drain: 60, injectAfter: 30, partitionS: 60, seed: 1, autoRepeat: 2 }, runs: shuffle(r2, SEED + 2) };

// R3 (reviewer comment 10): all arms at one common rate, 4 tx/s (within every capacity), N = 4 and 10, W0 and W2, 5 runs per cell.
const r3 = [];
for (const [platform, consensus] of [['besu', 'qbft'], ['fabric', 'raft'], ['fabric', 'bft']]) for (const n of [4, 10]) for (const w of ['W0', 'W2']) for (let k = 1; k <= 5; k++)
  r3.push({ id: `r3-${platform}-${consensus}-${n}-${w}-S0-k${pad(k)}`, platform, consensus, n, net: w, scenario: 'S0', rate: 4, seed: k });
const R3 = { name: 'R3-matched-rate', note: 'Review E3: steady state at a common 4 tx/s, N = 4 and 10, W0 and W2, 5 runs per cell, randomised.',
  defaults: { warmup: 60, duration: 120, drain: 60, seed: 1, autoRepeat: 2 }, runs: shuffle(r3, SEED + 3) };

// R4 (reviewer comment 5, added 2026-12-10 after R1-R3 were planned): Fabric with one peer organisation (one peer)
// per member, N = 4, W1; capacity sweep as in Phase 1a, three sweeps per arm. Networks prebuilt/<consensus>-4-pm4
// (gen-network.js --peer-orgs 4). 9 containers x 0.5 core = 4.5 cores per arm.
const R4_LADDER = [5, 10, 20, 30, 40, 60];
const r4groups = [];
for (const consensus of ['raft', 'bft']) for (const s of [1, 2, 3]) {
  const g = `fabric-${consensus}-4-pm4-W1-s${s}`;
  r4groups.push(R4_LADDER.map((rate) => ({ id: `r4-fabric-${consensus}-4-pm4-W1-s${s}-r${rate}`, platform: 'fabric', consensus, n: 4,
    variant: 'pm4', net: 'W1', scenario: 'S0', rate, seed: s, sweepGroup: g })));
}
const R4 = { name: 'R4-peer-per-member', note: 'Review E4: Fabric Raft and SmartBFT capacity with one peer per member, N = 4, W1, 3 sweeps each; cell order randomised, rates ascending.',
  defaults: { warmup: 60, duration: 90, drain: 30, seed: 1, autoRepeat: 2 }, runs: shuffle(r4groups, SEED + 4).flat() };

mkdirSync(OUT, { recursive: true });
for (const p of [R1, R2, R3, R4]) {
  const f = join(OUT, `${p.name}.json`);
  if (existsSync(f)) { console.log(`exists, not overwritten: ${f}`); continue; }
  writeFileSync(f, JSON.stringify({ ...p, generated: new Date().toISOString(), generator: 'harness/scripts/plan-review.mjs', seed: SEED }, null, 2));
  console.log(`${p.name}: ${p.runs.length} runs -> ${f}`);
}
