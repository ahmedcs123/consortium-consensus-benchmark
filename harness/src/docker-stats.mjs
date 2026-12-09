// Resource sampler. Same method as the exam study (harness/src/docker-stats.js there, validated 2026-11-19:
// CPU +0.23 %, memory +0.26 %): reads the Docker Engine API from the host every intervalMs.
// CPU-seconds = difference of the cumulative cgroup counter (cpu_stats.cpu_usage.total_usage, ns);
// memory = usage minus inactive_file (what `docker stats` shows). New here: the raw samples are kept so that
// per-node CPU and memory time series can be plotted, and a measurement-window summary is computed.
import http from 'node:http';

const SOCKET = process.platform === 'win32' ? '\\\\.\\pipe\\docker_engine' : '/var/run/docker.sock';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function engineGet(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCKET, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode >= 300) return reject(new Error(`Docker API ${res.statusCode}: ${body.slice(0, 200)}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Docker API timeout')));
    req.end();
  });
}

export async function readStats(name) {
  const s = await engineGet(`/containers/${encodeURIComponent(name)}/stats?stream=false&one-shot=true`);
  const cpuNs = s.cpu_stats?.cpu_usage?.total_usage ?? null;
  const usage = s.memory_stats?.usage ?? null;
  const inactive = s.memory_stats?.stats?.inactive_file ?? 0;
  const nets = s.networks ? Object.values(s.networks) : [];
  return {
    tMs: Date.now(), cpuNs, memBytes: usage == null ? null : usage - inactive,
    rxBytes: nets.reduce((a, n) => a + (n.rx_bytes || 0), 0), txBytes: nets.reduce((a, n) => a + (n.tx_bytes || 0), 0),
  };
}

export function startSampler(names, intervalMs = 1000) {
  const samples = Object.fromEntries(names.map((n) => [n, []]));
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      await Promise.all(names.map(async (n) => {
        try { samples[n].push(await readStats(n)); } catch (e) { samples[n].push({ tMs: Date.now(), error: String(e.message) }); }
      }));
      await sleep(Math.max(0, intervalMs - (Date.now() - started)));
    }
  })();
  return { samples, async stop() { stopped = true; await loop; return samples; } };
}

/** Summary per container over [fromMs, toMs] (the load generator's measurement window). */
export function summarize(samples, fromMs = -Infinity, toMs = Infinity) {
  const out = {};
  for (const [name, arr] of Object.entries(samples)) {
    const ok = arr.filter((s) => s.cpuNs != null && s.tMs >= fromMs && s.tMs <= toMs);
    const gaps = ok.slice(1).map((s, i) => s.tMs - ok[i].tMs);
    const spanS = ok.length >= 2 ? (ok[ok.length - 1].tMs - ok[0].tMs) / 1000 : null;
    // after a docker kill the counter reads 0: the max keeps the CPU used up to the kill
    const cpuSeconds = ok.length >= 2 ? (Math.max(...ok.map((s) => s.cpuNs)) - ok[0].cpuNs) / 1e9 : null;
    out[name] = {
      samples: ok.length,
      errors: arr.filter((s) => s.error && s.tMs >= fromMs && s.tMs <= toMs).length,
      cpuSeconds,
      cpuCoresMean: cpuSeconds != null && spanS ? Math.round((cpuSeconds / spanS) * 1000) / 1000 : null,
      memMaxMiB: ok.length ? Math.round(Math.max(...ok.map((s) => s.memBytes ?? 0)) / 1048576) : null,
      netRxMiB: ok.length >= 2 ? Math.round(((ok[ok.length - 1].rxBytes - ok[0].rxBytes) / 1048576) * 100) / 100 : null,
      netTxMiB: ok.length >= 2 ? Math.round(((ok[ok.length - 1].txBytes - ok[0].txBytes) / 1048576) * 100) / 100 : null,
      intervalMeanMs: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
      intervalMaxMs: gaps.length ? Math.max(...gaps) : null,
    };
  }
  return out;
}
