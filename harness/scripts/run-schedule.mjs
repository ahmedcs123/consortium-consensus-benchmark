#!/usr/bin/env node
// Unattended run scheduler for the consortium consensus benchmark. Runs on the laptop (Windows or Linux) from the
// repo root, drives Docker through the CLI and samples resources through the Docker Engine API.
//   node harness/scripts/run-schedule.mjs --plan harness/plans/<plan>.json [--resume] [--dry-run] [--only <id>]
// For every run in the plan:
//   1. fresh network (compose down -v, up, platform bootstrap; Besu: readiness check + contract deploy)
//   2. optional netem profile on every consensus/peer container (W0 none, W1 national WAN, W2 cross-region WAN)
//   3. resource sampler (1 s) + load generator in its own container (open loop)
//   4. teardown (compose down -v)
// Outputs per run: results/raw/<id>.json (load generator: every transaction) and results/raw/<id>.run.json
// (this script: steps, timings, netem check, resources, validity checks). results/raw/schedule-log.jsonl gets
// one line per run. With --resume, runs whose <id>.run.json has status "ok" are skipped.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startSampler, summarize } from '../src/docker-stats.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (n) => argv.includes(`--${n}`);
const planPath = resolve(ROOT, arg('plan', 'harness/plans/pilot.json'));
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const RESUME = has('resume');
const DRY = has('dry-run');
const ONLY = arg('only', null);
const RESULTS = join(ROOT, 'results', 'raw');
mkdirSync(RESULTS, { recursive: true });

const LOADGEN_IMAGE = 'ccb/loadgen:1.0';
const NETEM_IMAGE = 'ccb/netem:1.0';
const NET_PROFILES = {
  W0: null,
  W1: { delay: '20ms', jitter: '5ms', loss: '0.1%' }, // national WAN between universities
  W2: { delay: '80ms', jitter: '20ms', loss: '1%' }, // cross-region WAN
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a); // local time of the laptop

/** Runs a command (no shell), returns { code, out, err, ms }. Never throws. */
function sh(cmd, args, { cwd = ROOT, timeoutMs = 15 * 60 * 1000, echo = false } = {}) {
  if (DRY) { log('DRY', cwd === ROOT ? '' : `(cd ${cwd})`, cmd, args.join(' ')); return Promise.resolve({ code: 0, out: '', err: '', ms: 0 }); }
  return new Promise((res) => {
    const t0 = now();
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; if (echo) process.stdout.write(d); });
    p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { p.kill(); err += `\nTIMEOUT after ${timeoutMs} ms`; }, timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); res({ code: -1, out, err: err + e.message, ms: now() - t0 }); });
    p.on('close', (code) => { clearTimeout(timer); res({ code, out, err, ms: now() - t0 }); });
  });
}

const fileSha = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16) : null);
const harnessFingerprint = () => Object.fromEntries([
  'harness/scripts/run-schedule.mjs', 'harness/src/docker-stats.mjs', 'loadgen/src/run.mjs', 'loadgen/src/besu.mjs',
  'loadgen/src/fabric.mjs', 'loadgen/build/Anchor.json', 'besu/scripts/gen-network.mjs', 'fabric/scripts/gen-network.js',
  'fabric/scripts/bootstrap-channel.sh', 'fabric/scripts/osn-join.js', 'fabric/scripts/membership.sh',
].map((f) => [f, fileSha(join(ROOT, f))]));

async function imageId(name) { const r = await sh('docker', ['image', 'inspect', name, '--format', '{{.Id}}']); return r.code === 0 ? r.out.trim() : null; }

// ---------------- platform set-up ----------------
// Review experiments (2026-12-10): an optional run.variant selects a separate network folder
// (fabric: prebuilt/<consensus>-<n>-<variant>; besu: network/qbft-<n>-<variant>, generated with run.genArgs).
// Without run.variant the folders are exactly those of the main experiment.
const variantSuffix = (run) => (run.variant ? `-${run.variant}` : '');
function netDirOf(run) {
  if (run.platform === 'fabric') return join(ROOT, 'fabric', 'network', 'prebuilt', `${run.consensus}-${run.n}${variantSuffix(run)}`);
  return join(ROOT, 'besu', 'network', `qbft-${run.n}${variantSuffix(run)}`);
}

async function upFabric(dir, rec) {
  const step = async (name, args, check) => {
    const r = await sh('docker', ['compose', ...args], { cwd: dir });
    rec.steps.push({ name, code: r.code, ms: r.ms });
    if (r.code !== 0 || (check && !check.test(r.out))) throw new Error(`${name} failed: ${(r.err || r.out).slice(-400)}`);
    return r;
  };
  await step('down', ['--profile', 'spare', 'down', '-v']);
  if (!DRY) rmSync(join(dir, 'shared', 'ccid'), { force: true });
  await step('up', ['up', '-d']);
  await step('osn-join', ['run', '--rm', 'joiner', 'node', '/scripts/osn-join.js'], DRY ? null : /ORDERERS JOINED/);
  await step('bootstrap', ['run', '--rm', 'tools', '/scripts/bootstrap-channel.sh'], DRY ? null : /SMOKE OK/);
  const meta = JSON.parse(readFileSync(join(dir, 'network.json'), 'utf8'));
  return { network: 'ccb-fabric', nodes: [...meta.orderers, ...meta.peers.map((p) => p.host)], extra: ['anchorcc'], meta };
}

async function upBesu(dir, run, rec) {
  const besuDir = join(ROOT, 'besu');
  // Always (re)generate: idempotent when the genesis settings match (keys reused, compose rewritten with the
  // current CPU rule); an older-genesis folder is moved aside by the generator, never reused silently.
  const genArgs = run.variant ? ['--out', `network/qbft-${run.n}${variantSuffix(run)}`, ...(run.genArgs || [])] : [];
  const g = await sh('node', ['scripts/gen-network.mjs', '--n', String(run.n), ...genArgs], { cwd: besuDir });
  rec.steps.push({ name: 'gen-network', code: g.code, ms: g.ms });
  if (g.code !== 0 || !/written for/.test(g.out) && !DRY) throw new Error(`gen-network failed: ${(g.err || g.out).slice(-300)}`);
  const step = async (name, cmd, args, cwd, check) => {
    const r = await sh(cmd, args, { cwd });
    rec.steps.push({ name, code: r.code, ms: r.ms });
    if (r.code !== 0 || (check && !check.test(r.out))) throw new Error(`${name} failed: ${(r.err || r.out).slice(-400)}`);
    return r;
  };
  await step('down', 'docker', ['compose', '--profile', 'spare', 'down', '-v'], dir);
  if (!DRY) rmSync(join(dir, 'anchor-contract.json'), { force: true });
  await step('up', 'docker', ['compose', 'up', '-d'], dir);
  const ready = await step('check-network', 'node', ['scripts/check-network.mjs', '--net', `network/qbft-${run.n}${variantSuffix(run)}`, '--timeout', '600'], besuDir, DRY ? null : /NETWORK OK/);
  const m = /ready after ([\d.]+) s/.exec(ready.out); rec.besuReadyS = m ? Number(m[1]) : null;
  await step('deploy', 'docker', ['run', '--rm', '--network', 'ccb-besu', '-v', `${dir}:/net`, LOADGEN_IMAGE, 'deploy', '--net', '/net'], ROOT, DRY ? null : /DEPLOYED/);
  const meta = JSON.parse(readFileSync(join(dir, 'network.json'), 'utf8'));
  return { network: 'ccb-besu', nodes: meta.containers, extra: [], meta };
}

// --profile spare: also removes the spare node of scenario S4 (no effect when it was never started)
async function down(dir) { return sh('docker', ['compose', '--profile', 'spare', 'down', '-v'], { cwd: dir }); }

// ---------------- netem ----------------
async function applyNetem(containers, profileName, rec) {
  const p = NET_PROFILES[profileName];
  rec.netem = { profile: profileName, settings: p, image: p ? await imageId(NETEM_IMAGE) : null, containers: {} };
  if (!p) return;
  for (const c of containers) {
    const base = ['run', '--rm', '--net', `container:${c}`, '--cap-add', 'NET_ADMIN', NETEM_IMAGE, 'tc', 'qdisc'];
    const add = await sh('docker', [...base, 'add', 'dev', 'eth0', 'root', 'netem', 'delay', p.delay, p.jitter, 'distribution', 'normal', 'loss', p.loss]);
    const show = await sh('docker', [...base, 'show', 'dev', 'eth0']);
    const ok = DRY || (add.code === 0 && /netem/.test(show.out) && show.out.includes(`delay ${p.delay}`));
    rec.netem.containers[c] = { ok, qdisc: show.out.trim().split('\n')[0] || null };
    if (!ok) throw new Error(`netem not in effect on ${c}: ${add.err.slice(-200)}`);
  }
}

// ---------------- faults (S1 crash non-leader, S2 crash leader, S3 minority partition) ----------------
async function queryLeader(cfg, dir, netName) {
  const r = await sh('docker', ['run', '--rm', '--network', netName, '-v', `${dir}:/net`, LOADGEN_IMAGE, 'leader', '--platform', cfg.platform, '--net', '/net'], { timeoutMs: 60000 });
  const m = /LEADER (\{.*\})/.exec(r.out);
  return m ? JSON.parse(m[1]) : { error: (r.err || r.out).slice(-200) };
}

/** Consensus nodes that may be targeted: never the Besu block watcher (validator 1), never Fabric peers. */
function consensusNodes(cfg, net) {
  if (cfg.platform === 'besu') return net.meta.containers;
  return net.meta.orderers;
}

async function partition(containers, profileName, on) {
  const p = NET_PROFILES[profileName];
  for (const c of containers) {
    const base = ['run', '--rm', '--net', `container:${c}`, '--cap-add', 'NET_ADMIN', NETEM_IMAGE, 'tc', 'qdisc'];
    let r;
    if (on) r = await sh('docker', [...base, p ? 'change' : 'add', 'dev', 'eth0', 'root', 'netem', ...(p ? ['delay', p.delay, p.jitter, 'distribution', 'normal'] : []), 'loss', '100%']);
    else if (p) r = await sh('docker', [...base, 'change', 'dev', 'eth0', 'root', 'netem', 'delay', p.delay, p.jitter, 'distribution', 'normal', 'loss', p.loss]);
    else r = await sh('docker', [...base, 'del', 'dev', 'eth0', 'root']);
    if (r.code !== 0 && !DRY) throw new Error(`partition ${on ? 'on' : 'off'} failed on ${c}: ${r.err.slice(-200)}`);
  }
}

/** Waits for the load generator's start marker, then injects the scenario's fault at measureStart + injectAfter s. */
async function runFault(cfg, dir, net, rec) {
  const sc = cfg.scenario || 'S0';
  if (sc === 'S0') return;
  if (DRY) { log(`DRY fault ${sc} at measureStart + ${cfg.injectAfter} s`); return; }
  const fault = rec.fault = { scenario: sc, injectAfterS: cfg.injectAfter, partitionS: sc === 'S3' ? cfg.partitionS : null };
  const marker = join(RESULTS, `${cfg.id}.started.json`);
  const t0 = now();
  while (!existsSync(marker)) { if (now() - t0 > 15 * 60 * 1000) throw new Error('no start marker from loadgen'); await sleep(500); }
  const m = JSON.parse(readFileSync(marker, 'utf8'));
  const injectAt = m.measureStart + cfg.injectAfter * 1000;
  await sleep(Math.max(0, injectAt - now() - 4000));
  const nodes = consensusNodes(cfg, net);
  const watcher = cfg.platform === 'besu' ? net.meta.containers[0] : null;
  const k = Math.floor((net.meta.n - 1) / 3); // same number of isolated nodes for every platform (BFT f)

  let leader = await queryLeader(cfg, dir, net.network);
  fault.leaderBefore = leader;
  if (sc === 'S4' || sc === 'S5') {
    await sleep(Math.max(0, injectAt - now()));
    await runMembership(cfg, dir, net, fault, leader);
    fault.injectDoneMs = now();
    await sleep(20000);
    fault.leaderAfter = await queryLeader(cfg, dir, net.network);
    return;
  }
  let targets;
  if (sc === 'S2') {
    if (cfg.platform === 'besu') {
      // QBFT rotates the proposer every block: kill the validator expected to propose the next block
      // (re-query until that is not the watcher node).
      for (let i = 0; i < 20 && (!leader.nextProposer || leader.nextProposer === watcher); i++) { await sleep(300); leader = await queryLeader(cfg, dir, net.network); }
      targets = [leader.nextProposer];
    } else targets = [leader.leader];
  } else {
    const avoid = new Set([leader.leader, leader.nextProposer, leader.lastProposer, watcher].filter(Boolean));
    const cand = nodes.filter((c) => !avoid.has(c)).reverse(); // highest-numbered non-leader nodes
    targets = cand.slice(0, sc === 'S3' ? k : 1);
  }
  if (!targets.length || targets.some((t) => !t)) throw new Error(`could not choose fault target (${JSON.stringify(leader)})`);
  fault.targets = targets;
  await sleep(Math.max(0, injectAt - now()));
  fault.injectedAtMs = now();
  if (sc === 'S1' || sc === 'S2') {
    for (const c of targets) { const r = await sh('docker', ['kill', c]); if (r.code !== 0 && !DRY) throw new Error(`docker kill ${c}: ${r.err}`); }
  } else if (sc === 'S3') {
    await partition(targets, cfg.net, true);
    await sleep(cfg.partitionS * 1000);
    await partition(targets, cfg.net, false);
    fault.healedAtMs = now();
  }
  fault.injectDoneMs = now();
  await sleep(20000);
  fault.leaderAfter = await queryLeader(cfg, dir, net.network);
}

/** Operational-capacity rule (pre-registered): a run is "within capacity" when >= 99 % of the transactions scheduled
 *  in the measurement window committed AND latency shows no upward trend: the median latency of transactions
 *  scheduled in the last third of the window is <= 1.2 x that of the first third. */
function stabilityOf(res, cfg) {
  const t = res.tx, ms = res.marks.measureStart, me = ms + cfg.duration * 1000, third = (me - ms) / 3;
  const lat = (from, to) => { const v = []; t.sched.forEach((sc, i) => { if (sc >= from && sc < to && t.ok[i]) v.push(t.commit[i] - t.submit[i]); }); v.sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const first = lat(ms, ms + third), last = lat(me - third, me);
  const successRatio = res.summary.successRatio;
  const trendRatio = first && last ? Math.round((last / first) * 1000) / 1000 : null;
  return { successRatio, firstThirdP50Ms: first, lastThirdP50Ms: last, trendRatio,
    capacityOk: successRatio !== null && successRatio >= 0.99 && trendRatio !== null && trendRatio <= 1.2 };
}

// ---------------- membership (S4 a university joins, S5 a university leaves) ----------------
function spareOf(cfg, net) {
  if (cfg.platform === 'besu') return { container: net.meta.spare?.container, service: `besu${net.meta.n + 1}` };
  const host = `orderer${net.meta.n + 1}.${net.meta.ordererDomain}`;
  return { container: host, service: host };
}

/** S4 set-up (before the load starts): start the spare node so it is running (Besu: synced as a full node;
 *  Fabric: orderer up but not on the channel) before the consortium decides to admit it. */
async function startSpare(cfg, dir, net, rec) {
  const sp = spareOf(cfg, net);
  if (!sp.container) throw new Error('network has no spare node: regenerate it (besu gen-network.mjs) / run prebuild-membership.py (fabric)');
  if (cfg.platform === 'fabric' && !existsSync(join(dir, 'membership', `add-orderer${net.meta.n + 1}.tx`)) && !DRY)
    throw new Error(`${dir}/membership missing: run fabric/scripts/prebuild-membership.py`);
  const r = await sh('docker', ['compose', '--profile', 'spare', 'up', '-d', sp.service], { cwd: dir });
  rec.steps.push({ name: 'spare-up', code: r.code, ms: r.ms });
  if (r.code !== 0 && !DRY) throw new Error(`spare up failed: ${(r.err || r.out).slice(-300)}`);
  net.nodes = [...net.nodes, sp.container];
}

async function loadgenCmd(net, dir, args, tag) {
  const r = await sh('docker', ['run', '--rm', '--network', net.network, '-v', `${dir}:/net`, LOADGEN_IMAGE, ...args, '--net', '/net'], { timeoutMs: 360000 });
  const m = new RegExp(`${tag} (\\{.*\\})`).exec(r.out);
  if (!m) throw new Error(`${args[0]} failed: ${(r.err || r.out).slice(-300)}`);
  return JSON.parse(m[1]);
}

/** Runs the membership change at the injection time; fills fault.membership with epoch-ms timings. */
async function runMembership(cfg, dir, net, fault, leader) {
  const sc = fault.scenario;
  const mem = fault.membership = { action: sc === 'S4' ? 'add' : 'remove' };
  const nodes = consensusNodes(cfg, net);
  if (sc === 'S4') fault.targets = [spareOf(cfg, net).container];
  else {
    const watcher = cfg.platform === 'besu' ? net.meta.containers[0] : null;
    const avoid = new Set([leader.leader, leader.nextProposer, leader.lastProposer, watcher].filter(Boolean));
    fault.targets = [nodes.filter((c) => !avoid.has(c)).reverse()[0]];
    if (!fault.targets[0]) throw new Error('no S5 target');
  }
  const target = fault.targets[0];
  fault.injectedAtMs = now();
  if (cfg.platform === 'besu') {
    const r = await loadgenCmd(net, dir, ['member', '--action', mem.action, ...(sc === 'S5' ? ['--target', target] : [])], 'MEMBER');
    Object.assign(mem, { startMs: r.startMs, submittedMs: r.votedMs, effectiveMs: r.effectiveMs, effectiveBlock: r.effectiveBlock,
      votes: r.votes, validatorsBefore: r.validatorsBefore, validatorsAfter: r.validatorsAfter });
    if (!r.effectiveMs) throw new Error('validator vote did not take effect');
  } else {
    const via = nodes.find((c) => c !== target);
    const K = nodes.indexOf(target) + 1;
    const r = await sh('docker', ['compose', 'run', '--rm', 'tools', '/scripts/membership.sh', mem.action, ...(sc === 'S5' ? [String(K)] : []), via], { cwd: dir, timeoutMs: 180000 });
    const m = /MEMBERSHIP .*start=(\d+) submitted=(\d+) committed=(\d+) configBlock=(\d+)/.exec(r.out);
    if (!m) throw new Error(`membership.sh failed: ${(r.err || r.out).slice(-400)}`);
    Object.assign(mem, { via, startMs: +m[1], submittedMs: +m[2], effectiveMs: +m[3], effectiveBlock: +m[4] });
    if (sc === 'S4') {
      const j = await sh('docker', ['compose', 'run', '--rm', '-e', `JOIN_HOSTS=${target}`, '-e', 'JOIN_BLOCK=membership/latest-config.block',
        'joiner', 'node', '/scripts/osn-join.js'], { cwd: dir, timeoutMs: 180000 });
      if (!/ORDERERS JOINED/.test(j.out)) throw new Error(`join of ${target} failed: ${(j.err || j.out).slice(-300)}`);
      mem.joinedMs = now();
      // caught up = the new orderer's channel height has reached the highest height of the others
      for (let i = 0; i < 120; i++) {
        const h = (await loadgenCmd(net, dir, ['heights', '--platform', 'fabric', '--extra', target], 'HEIGHTS')).heights;
        const others = Math.max(...nodes.map((c) => h[c] ?? 0));
        if (h[target] && h[target] >= others) { mem.caughtUpMs = now(); mem.caughtUpHeight = h[target]; break; }
        await sleep(1000);
      }
    }
  }
  if (sc === 'S5') { // the leaving university shuts its node down once the change is in effect
    const r = await sh('docker', ['stop', '-t', '10', target]);
    mem.stoppedMs = now(); if (r.code !== 0) throw new Error(`docker stop ${target}: ${r.err}`);
  }
  mem.reconfigS = mem.effectiveMs ? (mem.effectiveMs - fault.injectedAtMs) / 1000 : null;
  mem.catchUpS = mem.caughtUpMs ? (mem.caughtUpMs - fault.injectedAtMs) / 1000 : null;
}

/** Recovery metrics (1-s bins).
 *  outage = longest run of seconds without any commit after the injection (within the offered window);
 *  TTR    = seconds from the injection until transactions SUBMITTED from then on are again committed with normal
 *           latency: the first second s >= injection (S1/S2) or heal (S3) from which the median latency of the
 *           transactions submitted in each of the next 10 seconds is <= 1.5 x the pre-fault median (30 s before
 *           the injection) and none of them failed. Counting by submission time avoids the catch-up burst of the
 *           backlog making recovery look earlier than it is. */
function recoveryMetrics(res, fault, rate) {
  const t = res.tx;
  const commitsAt = new Map();
  const latBySec = new Map();
  const failBySec = new Map();
  t.submit.forEach((sub, i) => {
    const s = Math.floor(sub / 1000);
    if (t.ok[i]) {
      const c = Math.floor(t.commit[i] / 1000); commitsAt.set(c, (commitsAt.get(c) || 0) + 1);
      if (!latBySec.has(s)) latBySec.set(s, []); latBySec.get(s).push(t.commit[i] - sub);
    } else failBySec.set(s, (failBySec.get(s) || 0) + 1);
  });
  const med = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const inj = Math.floor(fault.injectedAtMs / 1000);
  const ref = fault.healedAtMs ? Math.floor(fault.healedAtMs / 1000) : inj;
  const end = Math.floor((res.marks.measureStart + res.config.durationS * 1000) / 1000);
  const preLat = []; for (let s = inj - 30; s < inj; s++) preLat.push(...(latBySec.get(s) || []));
  const preMed = med(preLat);
  let longestZero = 0, cur = 0;
  for (let s = inj; s <= end; s++) { if (!commitsAt.get(s)) { cur++; longestZero = Math.max(longestZero, cur); } else cur = 0; }
  const good = (s) => { const l = latBySec.get(s); return (!failBySec.get(s)) && (!l || med(l) <= 1.5 * preMed); };
  let recS = null;
  for (let s = ref; s <= end - 10; s++) {
    let ok = true; for (let j = 0; j < 10; j++) if (!good(s + j)) { ok = false; break; }
    if (ok) { recS = s; break; }
  }
  const failedAfter = [...failBySec.entries()].filter(([s]) => s >= inj).reduce((a, [, n]) => a + n, 0);
  return {
    preFaultLatencyMedianMs: preMed,
    outageS: longestZero,
    timeToRecoverS: recS === null ? null : recS - inj,
    timeToRecoverAfterHealS: fault.healedAtMs && recS !== null ? recS - ref : null,
    failedAfterInjection: failedAfter,
    offeredRate: rate,
  };
}

// ---------------- one run ----------------
async function doRun(run, defaults) {
  const cfg = { warmup: 60, duration: 60, drain: 60, net: 'W0', seed: 1, scenario: 'S0', injectAfter: 30, partitionS: 60, maxPreFaultP50Ms: 3000, ...defaults, ...run };
  const dir = netDirOf(cfg);
  const rec = { schema: 1, id: cfg.id, plan: plan.name, cfg, startedAt: new Date().toISOString(), steps: [], status: 'running',
    host: { platform: process.platform, node: process.version }, harness: harnessFingerprint() };
  const runFile = join(RESULTS, `${cfg.id}.run.json`);
  const save = () => { if (!DRY) writeFileSync(runFile, JSON.stringify(rec, null, 1)); };
  let sampler = null;
  try {
    rec.images = { loadgen: await imageId(LOADGEN_IMAGE) };
    const t0 = now();
    const net = cfg.platform === 'fabric' ? await upFabric(dir, rec) : await upBesu(dir, cfg, rec);
    if (cfg.scenario === 'S4') await startSpare(cfg, dir, net, rec);
    rec.setupMs = now() - t0;
    rec.network = { name: net.network, nodes: net.nodes, consensus: net.meta.consensus, n: net.meta.n, cpusPerNode: net.meta.cpusPerNode };
    await applyNetem(net.nodes, cfg.net, rec);

    const lgName = `ccb-loadgen-${cfg.id}`.slice(0, 60);
    sampler = DRY ? null : startSampler([...net.nodes, ...net.extra, lgName], 1000);
    const lgArgs = ['run', '--rm', '--name', lgName, '--network', net.network, '-v', `${dir}:/net`, '-v', `${RESULTS}:/results`,
      LOADGEN_IMAGE, 'run', '--platform', cfg.platform, '--net', '/net', '--rate', String(cfg.rate), '--warmup', String(cfg.warmup),
      '--duration', String(cfg.duration), '--drain', String(cfg.drain), '--seed', String(cfg.seed), '--id', cfg.id, '--out', '/results'];
    log(`  load ${cfg.rate} tx/s, warm-up ${cfg.warmup} s, measure ${cfg.duration} s`);
    if (!DRY) rmSync(join(RESULTS, `${cfg.id}.started.json`), { force: true });
    const lgP = sh('docker', lgArgs, { timeoutMs: (cfg.warmup + cfg.duration + cfg.drain + 600) * 1000 });
    const faultP = runFault(cfg, dir, net, rec).catch((e) => { rec.faultError = String(e.message || e); });
    const lg = await lgP;
    await faultP;
    if (rec.faultError) throw new Error(`fault injection failed: ${rec.faultError}`);
    rec.steps.push({ name: 'loadgen', code: lg.code, ms: lg.ms });
    rec.loadgenStdout = lg.out.split('\n').filter((l) => /SUMMARY|setup|wrote/.test(l));
    const samples = sampler ? await sampler.stop() : {}; sampler = null;
    if (lg.code !== 0) throw new Error(`loadgen exit ${lg.code}: ${(lg.err || lg.out).slice(-400)}`);

    if (!DRY) {
      const res = JSON.parse(readFileSync(join(RESULTS, `${cfg.id}.json`), 'utf8'));
      const mFrom = res.marks.measureStart, mTo = res.marks.measureStart + cfg.duration * 1000;
      rec.resources = { window: summarize(samples, mFrom, mTo), whole: summarize(samples) };
      rec.series = Object.fromEntries(Object.entries(samples).map(([k, arr]) => [k, arr.filter((s) => s.cpuNs != null).map((s) => [s.tMs, s.cpuNs, s.memBytes])]));
      const s = res.summary;
      rec.summary = s;
      const killed = new Set(rec.fault && ['S1', 'S2', 'S5'].includes(rec.fault.scenario) ? rec.fault.targets : []);
      const samplerErrors = Object.entries(rec.resources.window).filter(([k]) => !killed.has(k)).reduce((a, [, x]) => a + x.errors, 0);
      if (rec.fault && rec.fault.injectedAtMs) {
        rec.recovery = recoveryMetrics(res, rec.fault, cfg.rate);
        // the system must be healthy before the fault, otherwise outage/TTR are meaningless (pilot-3b S2: p50 ~45 s before the fault)
        rec.recovery.maxPreFaultP50Ms = cfg.maxPreFaultP50Ms;
        rec.recovery.baselineOk = rec.recovery.preFaultLatencyMedianMs !== null && rec.recovery.preFaultLatencyMedianMs <= cfg.maxPreFaultP50Ms;
      }
      rec.stability = stabilityOf(res, cfg);
      rec.checks = {
        capacityOk: rec.stability.capacityOk, // operational capacity rule (pre-registered): >= 99 % committed, no upward latency trend
        clientSendLagP99Ms: s.sendLagMs?.p99 ?? null,
        clientOk: (s.sendLagMs?.p99 ?? 0) < 500, // client kept the open-loop schedule
        samplerErrors,
        samplerOk: samplerErrors === 0,
      };
    }
    rec.status = 'ok';
  } catch (e) {
    rec.status = 'error';
    rec.error = String(e.message || e).slice(0, 2000);
    if (sampler) await sampler.stop().catch(() => {});
  } finally {
    const d = await down(dir);
    rec.steps.push({ name: 'teardown', code: d.code, ms: d.ms });
    rec.endedAt = new Date().toISOString();
    save();
    if (!DRY) appendFileSync(join(RESULTS, 'schedule-log.jsonl'), JSON.stringify({ id: cfg.id, plan: plan.name, status: rec.status,
      error: rec.error || null, startedAt: rec.startedAt, endedAt: rec.endedAt, tps: rec.summary?.throughputTps ?? null,
      p50: rec.summary?.latencyMs?.p50 ?? null, p95: rec.summary?.latencyMs?.p95 ?? null, checks: rec.checks || null,
      fault: rec.fault ? { scenario: rec.fault.scenario, targets: rec.fault.targets } : null, recovery: rec.recovery || null,
      membership: rec.fault?.membership ? { reconfigS: rec.fault.membership.reconfigS, catchUpS: rec.fault.membership.catchUpS } : null }) + '\n');
  }
  return rec;
}

// ---------------- main ----------------
const runs = plan.runs.filter((r) => !ONLY || r.id === ONLY);
log(`plan ${plan.name}: ${runs.length} runs${RESUME ? ' (resume)' : ''}${DRY ? ' (dry run)' : ''}`);
if (!DRY) {
  for (const img of [LOADGEN_IMAGE, ...(runs.some((r) => (r.net || plan.defaults?.net || 'W0') !== 'W0' || (r.scenario || plan.defaults?.scenario) === 'S3') ? [NETEM_IMAGE] : [])]) {
    if (!(await imageId(img))) { console.error(`missing image ${img}: build it first (see README)`); process.exit(1); }
  }
}
let done = 0, failed = 0, skipped = 0, aboveCap = 0;
// Capacity sweep: runs with the same `sweepGroup` are ordered by increasing rate; once a rate is beyond capacity
// (checks.capacityOk false) in `sweepStopAfter` (default 1) runs of the group, the higher rates of that group are skipped.
const groupFails = new Map();
const noteGroup = (run, rec) => { if (run.sweepGroup && rec && rec.status === 'ok' && rec.checks && rec.checks.capacityOk === false) groupFails.set(run.sweepGroup, (groupFails.get(run.sweepGroup) || 0) + 1); };
// Pre-registered repeats (docs/PREREGISTRATION.md section 6): a run whose harness failed, or whose fault/membership
// scenario started from an unhealthy system (pre-fault gate), is repeated as <id>-rep1, <id>-rep2 (plan option
// `autoRepeat`, default 0 = off for pilots). Every record is kept; the analysis uses the last valid one.
const needsRepeat = (rec) => !rec || rec.status !== 'ok' || (rec.recovery && rec.recovery.baselineOk === false);
const AUTO_REPEAT = Number(plan.defaults?.autoRepeat ?? 0);
const loadRec = (id) => { const f = join(RESULTS, `${id}.run.json`); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; };
async function repeats(run, first) {
  let last = first;
  for (let i = 1; i <= AUTO_REPEAT && needsRepeat(last); i++) {
    const rid = `${run.id}-rep${i}`;
    const prev = RESUME ? loadRec(rid) : null;
    if (prev && prev.status === 'ok') { last = prev; continue; }
    log(`  repeat ${i}/${AUTO_REPEAT}: ${rid} (${last.status !== 'ok' ? 'harness error' : 'unhealthy before the fault'})`);
    last = await doRun({ ...run, id: rid, repeatOf: run.id }, plan.defaults || {});
    if (last.status === 'ok') { done++; logOk(last); } else { failed++; log(`  ERROR ${last.error}`); }
    if (!DRY) await sleep(5000);
  }
  return last;
}
for (const [k, run] of runs.entries()) {
  const runFile = join(RESULTS, `${run.id}.run.json`);
  if (RESUME && existsSync(runFile)) {
    const prev = JSON.parse(readFileSync(runFile, 'utf8'));
    if (prev.status === 'ok') { noteGroup(run, prev); skipped++; if (AUTO_REPEAT && needsRepeat(prev)) await repeats(run, prev); continue; }
  }
  if (run.sweepGroup && (groupFails.get(run.sweepGroup) || 0) >= (run.sweepStopAfter || plan.defaults?.sweepStopAfter || 1)) {
    aboveCap++; log(`[${k + 1}/${runs.length}] ${run.id} skipped: group ${run.sweepGroup} already beyond capacity at a lower rate`);
    if (!DRY) appendFileSync(join(RESULTS, 'schedule-log.jsonl'), JSON.stringify({ id: run.id, plan: plan.name, status: 'skipped-above-capacity', sweepGroup: run.sweepGroup, rate: run.rate }) + '\n');
    continue;
  }
  log(`[${k + 1}/${runs.length}] ${run.id} (${run.platform} ${run.consensus} N=${run.n}, ${run.net || plan.defaults?.net || 'W0'}, ${run.scenario || plan.defaults?.scenario || 'S0'})`);
  const rec = await doRun(run, plan.defaults || {});
  noteGroup(run, rec);
  if (rec.status === 'ok') { done++; logOk(rec); } else { failed++; log(`  ERROR ${rec.error}`); }
  if (!DRY) await sleep(5000);
  if (AUTO_REPEAT && !DRY) await repeats(run, rec);
}
function logOk(rec) {
  {
    const s = rec.summary || {};
    log(`  OK tps=${s.throughputTps} p50=${s.latencyMs?.p50} p95=${s.latencyMs?.p95} failed=${s.failed} timedOut=${s.timedOut}` +
      (rec.recovery ? `  fault=${rec.fault.scenario}:${rec.fault.targets.join(',')} outage=${rec.recovery.outageS}s TTR=${rec.recovery.timeToRecoverS}s` : '') +
      (rec.fault?.membership ? ` reconfig=${rec.fault.membership.reconfigS}s` + (rec.fault.membership.catchUpS != null ? ` catchUp=${rec.fault.membership.catchUpS}s` : '') : '') +
      (rec.recovery && !rec.recovery.baselineOk ? '  WARNING unhealthy before fault (pre-fault p50 ' + rec.recovery.preFaultLatencyMedianMs + ' ms) - repeat run' : '') +
      (rec.checks && !rec.checks.clientOk ? '  WARNING client send lag' : '') + (rec.checks && !rec.checks.samplerOk ? '  WARNING sampler errors' : '') +
      (rec.checks && rec.checks.capacityOk === false && (!rec.fault) ? `  beyond capacity (success ${rec.stability.successRatio}, trend x${rec.stability.trendRatio})` : ''));
  }
}
log(`finished: ${done} ok, ${failed} error, ${skipped} skipped (already ok)` + (aboveCap ? `, ${aboveCap} skipped (above capacity)` : ''));
