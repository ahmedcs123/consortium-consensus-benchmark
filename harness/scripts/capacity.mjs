#!/usr/bin/env node
// Phase 1a analysis: operational capacity per cell (arm x N x W) from the capacity-sweep runs (ids m1a-*).
// Capacity = highest ladder rate that is within capacity (checks.capacityOk) with every lower rate of the cell also
// within capacity (pre-registered rule, docs/PREREGISTRATION.md). Writes results/capacity.json (an existing file is
// kept as capacity.<timestamp>.json) and prints a table.
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RAW = join(ROOT, 'results', 'raw');
const cells = {};
for (const f of readdirSync(RAW).filter((x) => /^m1a-.*\.run\.json$/.test(x))) {
  const rec = JSON.parse(readFileSync(join(RAW, f), 'utf8'));
  if (rec.status !== 'ok') continue;
  const g = rec.cfg.sweepGroup;  // per sweep; the cell is the sweep group without a -sK suffix (deviation D2)
  (cells[g] ||= { runs: [] }).runs.push({
    rate: rec.cfg.rate, capacityOk: rec.checks?.capacityOk ?? null, successRatio: rec.stability?.successRatio ?? null,
    trendRatio: rec.stability?.trendRatio ?? null, tps: rec.summary?.throughputTps ?? null,
    p50: rec.summary?.latencyMs?.p50 ?? null, p95: rec.summary?.latencyMs?.p95 ?? null,
    clientOk: rec.checks?.clientOk ?? null, id: rec.id,
  });
}
for (const [g, c] of Object.entries(cells)) {
  // a repeated rate (<id>-repK after a harness error) replaces the earlier record of that rate
  const byRate = new Map();
  for (const x of c.runs.sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id))) byRate.set(x.rate, x);
  c.runs = [...byRate.values()];
  c.runs.sort((a, b) => a.rate - b.rate);
  // v1.0 rule (stability only), kept for reporting
  let capStab = null;
  for (const x of c.runs) { if (x.capacityOk) capStab = x.rate; else break; }
  c.capacityStabilityOnly = capStab;
  // Deviation D1 (docs/DEVIATIONS.md, 2026-12-02): in addition, p95 latency <= 2 x the p95 at the cell's lowest rate
  c.p95BoundMs = c.runs.length ? 2 * c.runs[0].p95 : null;
  for (const x of c.runs) x.withinLatencyBound = x.p95 !== null && x.p95 <= c.p95BoundMs;
  let cap = null;
  for (const x of c.runs) { if (x.capacityOk && x.withinLatencyBound) cap = x.rate; else break; }
  c.capacity = cap;
  c.firstBeyond = c.runs.find((x) => !(x.capacityOk && x.withinLatencyBound))?.rate ?? null;
  c.note = cap === null ? 'not within capacity even at the lowest rate' : c.firstBeyond === null ? 'within capacity at every rate run (capacity >= highest rate)' : '';
  c.clientWarning = c.runs.some((x) => x.clientOk === false);
}
// Deviation D2: a cell with several sweeps (<cell>, <cell>-s2, <cell>-s3) gets the median of the sweep capacities.
for (const g of Object.keys(cells).filter((k) => /-s\d+$/.test(k))) {
  const base = g.replace(/-s\d+$/, '');
  if (!cells[base]) continue;
  (cells[base].extraSweeps ||= {})[g] = cells[g];
  delete cells[g];
}
for (const c of Object.values(cells)) {
  if (!c.extraSweeps) continue;
  const caps = [c.capacity, ...Object.values(c.extraSweeps).map((x) => x.capacity)].map((v) => (v === null ? 0 : v)).sort((a, b) => a - b);
  c.sweepCapacities = caps;
  c.capacityFirstSweep = c.capacity;
  c.capacity = caps[Math.floor((caps.length - 1) / 2)] || null; // median (lower median for an even count)
  c.note = (c.note ? c.note + '; ' : '') + `median of ${caps.length} sweeps (D2)`;
}
const out = join(ROOT, 'results', 'capacity.json');
if (existsSync(out)) renameSync(out, join(ROOT, 'results', `capacity.${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
writeFileSync(out, JSON.stringify({ generated: new Date().toISOString(),
  rule: 'highest ladder rate with checks.capacityOk AND p95 <= 2 x p95 at the lowest rate of the cell, all lower rates also (deviation D1); capacityStabilityOnly = v1.0 rule', cells }, null, 1) + '\n');
console.log('cell'.padEnd(26), 'capacity', 'first-beyond', 'tps@cap', 'p95@cap', '(v1.0 rule)');
for (const g of Object.keys(cells).sort()) {
  const c = cells[g]; const at = c.runs.find((x) => x.rate === c.capacity) || {};
  console.log(g.padEnd(26), String(c.capacity).padEnd(8), String(c.firstBeyond).padEnd(12), String(at.tps ?? '-').padEnd(7), String(at.p95 ?? '-').padEnd(7), `(${c.capacityStabilityOnly})`, c.note, c.clientWarning ? 'CLIENT-LAG' : '');
}
console.log(`wrote ${out}`);
