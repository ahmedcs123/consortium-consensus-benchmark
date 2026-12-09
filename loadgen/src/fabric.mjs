// Fabric adapter: Fabric Gateway client. Two gateways (one per university peer, each with its own org's
// User1 identity); transactions alternate between them. A transaction is counted as committed when the
// gateway reports its commit status (block committed on the gateway peer).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createPrivateKey } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import { connect, hash, signers } from '@hyperledger/fabric-gateway';

export async function createFabricAdapter({ netDir, issuerOf, metaOf, hashOf }) {
  const meta = JSON.parse(readFileSync(join(netDir, 'network.json'), 'utf8'));
  const gateways = [];
  const contracts = meta.peers.map((p) => {
    const peerDir = join(netDir, 'crypto', 'peerOrganizations', p.domain);
    const tlsCa = readFileSync(join(peerDir, 'peers', p.host, 'tls', 'ca.crt'));
    const userMsp = join(peerDir, 'users', `User1@${p.domain}`, 'msp');
    const certFile = readdirSync(join(userMsp, 'signcerts'))[0];
    const keyFile = readdirSync(join(userMsp, 'keystore'))[0];
    const client = new grpc.Client(`${p.host}:7051`, grpc.credentials.createSsl(tlsCa), {
      'grpc.ssl_target_name_override': p.host,
      'grpc.max_receive_message_length': 32 * 1024 * 1024,
    });
    const gw = connect({
      client,
      identity: { mspId: p.msp, credentials: readFileSync(join(userMsp, 'signcerts', certFile)) },
      signer: signers.newPrivateKeySigner(createPrivateKey(readFileSync(join(userMsp, 'keystore', keyFile)))),
      hash: hash.sha256,
      evaluateOptions: () => ({ deadline: Date.now() + 15000 }),
      endorseOptions: () => ({ deadline: Date.now() + 30000 }),
      submitOptions: () => ({ deadline: Date.now() + 30000 }),
      commitStatusOptions: () => ({ deadline: Date.now() + 120000 }),
    });
    gateways.push({ gw, client });
    return gw.getNetwork(meta.channel).getContract('anchor');
  });

  // Readiness: each gateway must be able to get a transaction endorsed by both universities and committed.
  // Right after the channel is set up, cross-org gossip may not have converged yet and the gateway answers
  // "no combination of peers can be derived which satisfy the endorsement policy" (pilot 2026-11-30).
  const t0 = Date.now();
  for (const [g, c] of contracts.entries()) {
    for (let attempt = 1; ; attempt++) {
      try {
        const probe = (await import('node:crypto')).createHash('sha256').update(`probe|${Date.now()}|${g}|${attempt}`).digest('hex');
        const st = await c.submitAsync('anchor', { arguments: [probe, 'probe', 'readiness'] });
        if ((await st.getStatus()).successful) break;
      } catch (e) {
        if (Date.now() - t0 > 180000) throw new Error(`gateway ${g} not ready after 180 s: ${e.message}`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  const readyMs = Date.now() - t0;

  return {
    info: { platform: 'fabric', consensus: meta.consensus, n: meta.n, readyMs, gateways: meta.peers.map((p) => p.host), channel: meta.channel },
    async submit(i) {
      const c = contracts[i % contracts.length];
      try {
        const st = await c.submitAsync('anchor', { arguments: [hashOf(i), issuerOf(i), metaOf(i)] });
        const status = await st.getStatus();
        return { ok: status.successful, commitMs: Date.now(), block: Number(status.blockNumber), err: status.successful ? null : `code ${status.code}` };
      } catch (e) {
        const detail = e.details?.map?.((d) => d.message).join('; ');
        return { ok: false, commitMs: null, err: `${e.message}${detail ? ' | ' + detail : ''}`.slice(0, 300) };
      }
    },
    pendingCount: () => 0,
    blocks: () => [],
    async close() { for (const g of gateways) { g.gw.close(); g.client.close(); } },
  };
}

/** Current ordering-service leader from the orderers' operations endpoints (port 8443, Prometheus text):
 *  SmartBFT exposes consensus_BFT_is_leader, Raft consensus_etcdraft_is_leader (gauge per channel). */
export async function fabricLeader(netDir) {
  const meta = JSON.parse(readFileSync(join(netDir, 'network.json'), 'utf8'));
  const re = new RegExp(`consensus_(BFT|etcdraft)_is_leader\\{channel="${meta.channel}"\\} 1(\\s|$)`, 'm');
  const leaders = [];
  const down = [];
  await Promise.all(meta.orderers.map(async (host) => {
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 4000);
      const txt = await (await fetch(`http://${host}:8443/metrics`, { signal: ctrl.signal })).text();
      clearTimeout(t);
      if (re.test(txt)) leaders.push(host);
    } catch { down.push(host); }
  }));
  return { platform: 'fabric', consensus: meta.consensus, leader: leaders.length === 1 ? leaders[0] : null, leaders, unreachable: down };
}

/** Ledger height of the channel on each given orderer (operations port 8443), for the S4 catch-up check. */
export async function fabricHeights(netDir, extraHosts = []) {
  const meta = JSON.parse(readFileSync(join(netDir, 'network.json'), 'utf8'));
  const re = new RegExp(`^ledger_blockchain_height\\{channel="${meta.channel}"\\} (\\d+)`, 'm');
  const hosts = [...meta.orderers, ...extraHosts];
  const heights = {};
  await Promise.all(hosts.map(async (host) => {
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 4000);
      const txt = await (await fetch(`http://${host}:8443/metrics`, { signal: ctrl.signal })).text();
      clearTimeout(t);
      const m = re.exec(txt); heights[host] = m ? Number(m[1]) : null;
    } catch { heights[host] = null; }
  }));
  return { platform: 'fabric', heights };
}
