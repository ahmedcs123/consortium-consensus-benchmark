#!/usr/bin/env node
// Generates the plans of the main experiment (docs/PREREGISTRATION.md), split into overnight batches.
//
//   node harness/scripts/plan-gen.mjs --phase capacity                       -> plans/main/1a-capacity-bNN.json
//   node harness/scripts/capacity.mjs                                        -> results/capacity.json (after 1a)
//   node harness/scripts/plan-gen.mjs --phase resweep --cells besu-qbft-7,fabric-bft-10 [--sweeps 2]  (deviation D2)
//   node harness/scripts/plan-gen.mjs --phase steady      [--reps 10]        -> plans/main/1b-steady-bNN.json
//   node harness/scripts/plan-gen.mjs --phase faults      [--reps 10]        -> plans/main/2-faults-bNN.json
//   node harness/scripts/plan-gen.mjs --phase membership  [--reps 10]        -> plans/main/3-membership-bNN.json
//   node harness/scripts/plan-gen.mjs --phase sensitivity --cells besu-qbft-4,fabric-bft-7 [--scenarios S1,S2]
//
// Options: --hours 10 (batch length), --seed 20261201 (run-order randomisation), --out harness/plans/main.
// Never overwrites an existing plan file (a re-generation writes a new suffix) so executed plans stay as they were.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d; };
const PHASE = arg('phase');
const REPS = Number(arg('reps', '10'));
const HOURS = Number(arg('hours', '10'));
const SEED = Number(arg('seed', '20261201'));
const OUT = resolve(arg('out', join(ROOT, 'harness', 'plans', 'main')));

// ---- design (pre-registered) ----
const ARMS = [
  { platform: 'besu', consensus: 'qbft' },
  { platform: 'fabric', consensus: 'raft' },
  { platform: 'fabric', consensus: 'bft' },
];
const NS = [4, 7, 10];
const WS = ['W0', 'W1', 'W2'];
const LADDER = [5, 10, 20, 30, 40, 60, 80, 100];    // tx/s, identical for all arms
const LOAD_FRACTION = 0.7;                            // operating point = 70 % of the cell's capacity
const TIMING = {
  capacity: { warmup: 60, duration: 90, drain: 30 },
  steady: { warmup: 60, duration: 120, drain: 60 },
  faults: { warmup: 60, duration: 120, drain: 60, injectAfter: 30, partitionS: 60 },
  membership: { warmup: 60, duration: 120, drain: 60, injectAfter: 30 },
  sensitivity: { warmup: 60, duration: 120, drain: 60, injectAfter: 30, partitionS: 60 },
};
// measured on the laptop (pilots 2026-11-30 / 12-01): set-up + teardown per run, minutes
const SETUP_MIN = { besu: 1.6, fabric: 0.5 };
const estMin = (r, t) => SETUP_MIN[r.platform] + (t.warmup + t.duration + t.drain) / 60 + 0.3;

// ---- helpers ----
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle(a, r) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const cellKey = (a, n) => `${a.platform}-${a.consensus}-${n}`;
const pad = (x) => String(x).padStart(2, '0');

function capacityOf(a, n, w) {
  const f = join(ROOT, 'results', 'capacity.json');
  if (!existsSync(f)) { console.error('results/capacity.json missing: run phase capacity, then harness/scripts/capacity.mjs'); process.exit(1); }
  const c = JSON.parse(readFileSync(f, 'utf8')).cells[`${cellKey(a, n)}-${w}`];
  if (!c || !c.capacity) { console.error(`no capacity for ${cellKey(a, n)}-${w}`); process.exit(1); }
  return c.capacity;
}
const loadRate = (a, n, w) => Math.max(1, Math.round(LOAD_FRACTION * capacityOf(a, n, w)));

// ---- phases ----
let units = []; // each unit = array of runs that must stay together and in order (a sweep), or a single run
let timing, prefix, note;
const r = rng(SEED + PHASE.length);
if (PHASE === 'capacity') {
  timing = TIMING.capacity; prefix = '1a-capacity';
  note = 'Phase 1a: capacity sweep, S0, every arm x N x W, one run per rate, rates ascending; a cell stops at the first rate beyond capacity (checks.capacityOk false). Cell order randomised.';
  for (const a of ARMS) for (const n of NS) for (const w of WS) {
    const g = `${cellKey(a, n)}-${w}`;
    units.push(LADDER.map((rate) => ({ id: `m1a-${g}-r${rate}`, ...a, n, net: w, scenario: 'S0', rate, seed: 1, sweepGroup: g })));
  }
} else if (PHASE === 'resweep') {
  // Deviation D2: extra capacity sweeps for the given arm x N rows (all three W levels), ids ...-s2-, ...-s3-;
  // capacity.mjs then takes the median of the sweeps of a cell.
  timing = TIMING.capacity; prefix = '1a-resweep';
  const rows = (arg('cells', '') || '').split(',').filter(Boolean);
  const sweeps = Number(arg('sweeps', '2'));
  if (!rows.length) { console.error('--cells platform-consensus-N[,..] required'); process.exit(1); }
  note = `Deviation D2: ${sweeps} additional capacity sweeps for rows ${rows.join(', ')} (W0, W1, W2); final capacity = median of the sweeps.`;
  for (const row of rows) {
    const [platform, consensus, nS] = row.split('-'); const a = { platform, consensus }; const n = Number(nS);
    for (const w of WS) for (let k = 2; k <= sweeps + 1; k++) {
      const g = `${cellKey(a, n)}-${w}-s${k}`;
      units.push(LADDER.map((rate) => ({ id: `m1a-${g}-r${rate}`, ...a, n, net: w, scenario: 'S0', rate, seed: k, sweepGroup: g })));
    }
  }
} else if (PHASE === 'steady') {
  timing = TIMING.steady; prefix = '1b-steady';
  note = `Phase 1b: steady state S0 at ${LOAD_FRACTION * 100} % of each cell's capacity, ${REPS} runs per cell, fresh network per run, fully randomised order.`;
  for (const a of ARMS) for (const n of NS) for (const w of WS) for (let k = 1; k <= REPS; k++)
    units.push([{ id: `m1b-${cellKey(a, n)}-${w}-S0-k${pad(k)}`, ...a, n, net: w, scenario: 'S0', rate: loadRate(a, n, w), seed: k }]);
} else if (PHASE === 'faults') {
  timing = TIMING.faults; prefix = '2-faults';
  note = `Phase 2: faults S1-S3 under W1 at ${LOAD_FRACTION * 100} % of the W1 capacity, ${REPS} runs per cell, randomised.`;
  for (const a of ARMS) for (const n of NS) for (const s of ['S1', 'S2', 'S3']) for (let k = 1; k <= REPS; k++)
    units.push([{ id: `m2-${cellKey(a, n)}-W1-${s}-k${pad(k)}`, ...a, n, net: 'W1', scenario: s, rate: loadRate(a, n, 'W1'), seed: k }]);
} else if (PHASE === 'membership') {
  timing = TIMING.membership; prefix = '3-membership';
  note = `Phase 3: membership S4 (join) / S5 (leave) under W1, N = 4 and 7, at ${LOAD_FRACTION * 100} % of the W1 capacity, ${REPS} runs per cell, randomised.`;
  for (const a of ARMS) for (const n of [4, 7]) for (const s of ['S4', 'S5']) for (let k = 1; k <= REPS; k++)
    units.push([{ id: `m3-${cellKey(a, n)}-W1-${s}-k${pad(k)}`, ...a, n, net: 'W1', scenario: s, rate: loadRate(a, n, 'W1'), seed: k }]);
} else if (PHASE === 'sensitivity') {
  timing = TIMING.sensitivity; prefix = '4-sensitivity';
  const cells = (arg('cells', '') || '').split(',').filter(Boolean);
  const scs = (arg('scenarios', 'S1,S2,S3') || '').split(',').filter(Boolean);
  if (!cells.length) { console.error('--cells platform-consensus-N[,..] required (worst cells of phase 2)'); process.exit(1); }
  note = `Phase 4: sensitivity, cells ${cells.join(', ')} under W2, scenarios ${scs.join(', ')}, ${REPS} runs each, randomised.`;
  for (const c of cells) {
    const [platform, consensus, nS] = c.split('-'); const a = { platform, consensus }; const n = Number(nS);
    for (const s of scs) for (let k = 1; k <= REPS; k++)
      units.push([{ id: `m4-${cellKey(a, n)}-W2-${s}-k${pad(k)}`, ...a, n, net: 'W2', scenario: s, rate: loadRate(a, n, 'W2'), seed: k }]);
  }
} else { console.error('--phase capacity|steady|faults|membership|sensitivity'); process.exit(1); }

shuffle(units, r);
// split into batches of about HOURS hours (estimate assumes every run executes; sweeps usually stop early)
const batches = []; let cur = [], curMin = 0;
for (const u of units) {
  const m = u.reduce((s, x) => s + estMin(x, timing), 0);
  if (cur.length && curMin + m > HOURS * 60) { batches.push({ runs: cur, min: curMin }); cur = []; curMin = 0; }
  cur.push(...u); curMin += m;
}
if (cur.length) batches.push({ runs: cur, min: curMin });

mkdirSync(OUT, { recursive: true });
let total = 0, totalMin = 0;
batches.forEach((b, i) => {
  let file = join(OUT, `${prefix}-b${pad(i + 1)}.json`), v = 2;
  while (existsSync(file)) file = join(OUT, `${prefix}-b${pad(i + 1)}-v${v++}.json`);
  const name = file.split(/[\\/]/).pop().replace(/\.json$/, '');
  writeFileSync(file, JSON.stringify({ name, note, generated: new Date().toISOString(), generator: { phase: PHASE, reps: REPS, seed: SEED, hours: HOURS },
    estimatedHours: Math.round(b.min / 6) / 10, defaults: { ...timing, seed: 1, autoRepeat: 2 }, runs: b.runs }, null, 1) + '\n');
  total += b.runs.length; totalMin += b.min;
  console.log(`${name}: ${b.runs.length} runs, ~${(b.min / 60).toFixed(1)} h`);
});
console.log(`phase ${PHASE}: ${total} runs in ${batches.length} batch(es), ~${(totalMin / 60).toFixed(1)} h if every run executes`);
