// Generates a Besu QBFT network with N validators for the consortium consensus benchmark.
// Generalised from 05_Research_Exam_TimedRelease/arm-a-ledger/scripts/gen-network.js (fixed N = 4).
// Usage (from the besu folder, after `npm install`):
//   node scripts/gen-network.mjs --n 4 [--cpus 1.0] [--mem 1536m] [--heap 1g] [--block-period 1]
//                                [--out network/qbft-4] [--config-only]
// Writes: accounts.json (TEST-ONLY public mnemonic), qbftConfigFile.json, genesis.json, node<i>/key,
//         docker-compose.yml, network.json. Validator keys + genesis extraData come from
//         `besu operator generate-blockchain-config` (runs in the cached Besu image, needs Docker).
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, copyFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HDNodeWallet, Wallet, keccak256, toUtf8Bytes } from 'ethers';

export const BESU_IMAGE = 'hyperledger/besu:26.10.0@sha256:7ce78163f9de6733bb868c8bd2ebb4e6e90cc7cb950034ff8c333b1a0c27aace';
export const CHAIN_ID = 1337;
const TEST_MNEMONIC = 'test test test test test test test test test test test junk'; // public, test only

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const N = parseInt(arg('n', '4'), 10);
// CPU rule (decided 2026-11-30, revised): both platforms get the SAME TOTAL CPU budget for a given N,
// B(N) = 0.5 x (N + 3) cores (= what Fabric uses: N orderers + 2 peers + 1 chaincode container at 0.5 each).
// A Besu validator does consensus + execution + persistence in one process, so the budget is split over the
// N validators: 0.875 (N=4), 0.714 (N=7), 0.65 (N=10). --cpus overrides (diagnostics only).
const N_FOR_CPU = parseInt(arg('n', '4'), 10);
const CPUS = arg('cpus', String(Math.round((0.5 * (N_FOR_CPU + 3) / N_FOR_CPU) * 1000) / 1000));
const MEM = arg('mem', '1536m');
const HEAP = arg('heap', '1g');
const BLOCK_PERIOD = parseInt(arg('block-period', '1'), 10);
const ACCOUNTS = parseInt(arg('accounts', '100'), 10); // load-generator sender accounts (pilot 2026-11-30: 16 senders hit the per-sender pool limit)
// QBFT round timeout: Besu default (10 s). Pilot 2026-11-30: 2 s caused round-change cascades (block gaps 6-23 s) at 0.5 CPU/node.
const REQUEST_TIMEOUT = parseInt(arg('request-timeout', '10'), 10);
// Per-sender pool limit raised so overload shows as latency/timeouts, not as an artificial 'nonce too distant' rejection.
const MAX_FUTURE_BY_SENDER = parseInt(arg('max-future-by-sender', '10000'), 10);
if (!(N >= 4)) throw new Error('QBFT needs N >= 4 (N >= 3f+1)');
if (N > 30) throw new Error('N > 30 is outside the planned design');

const besuDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = resolve(arg('out', join(besuDir, 'network', `qbft-${N}`)));
const SUBNET = '172.29.0'; // the exam study used 172.28.0.0/24; a different subnet avoids clashes
const ip = (i) => `${SUBNET}.${11 + i}`;
const RPC_HOST_PORT = (i) => 18600 + i;

const nf = join(out, 'networkFiles');
// If the folder holds a network made with different genesis settings, move it aside (never delete it):
// reusing it would silently keep the old genesis.
const wantedConfig = () => JSON.stringify({ n: N, bp: BLOCK_PERIOD, to: REQUEST_TIMEOUT, acc: ACCOUNTS });
if (existsSync(join(out, 'network.json'))) {
  const old = JSON.parse(readFileSync(join(out, 'network.json'), 'utf8'));
  const had = JSON.stringify({ n: old.n, bp: old.blockPeriodSeconds, to: old.requestTimeoutSeconds, acc: old.accounts });
  if (had !== wantedConfig()) {
    const moved = `${out}.old-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    renameSync(out, moved);
    console.log(`existing network had other genesis settings; moved to ${moved}`);
  }
}
const generatedComplete = () =>
  existsSync(join(nf, 'genesis.json')) && existsSync(join(nf, 'keys')) &&
  readdirSync(join(nf, 'keys')).filter((d) => existsSync(join(nf, 'keys', d, 'key.pub'))).length === N;
if (existsSync(nf) && !generatedComplete()) {
  console.error(`Incomplete or different-size network in ${nf}. Use another --out folder or delete that folder by hand.`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });

// 1. Test accounts (public test mnemonic; never use on a real network)
const accounts = Array.from({ length: ACCOUNTS }, (_, i) => {
  const w = HDNodeWallet.fromPhrase(TEST_MNEMONIC, undefined, `m/44'/60'/0'/0/${i}`);
  return { index: i, address: w.address, privateKey: w.privateKey };
});
writeFileSync(join(out, 'accounts.json'),
  JSON.stringify({ note: 'TEST ONLY - public mnemonic, never use on a real network', accounts }, null, 2));

// 2. QBFT config (London EVM, zero base fee). Block period is a design parameter (default 1 s,
//    matched to the Fabric batch timeout of 1 s); requesttimeoutseconds = Besu default 10 s (see REQUEST_TIMEOUT).
const alloc = Object.fromEntries(accounts.map((a) => [a.address.slice(2).toLowerCase(), { balance: '0xd3c21bcecceda1000000' }]));
const qbftConfig = {
  genesis: {
    config: {
      chainId: CHAIN_ID,
      berlinBlock: 0,
      londonBlock: 0,
      zeroBaseFee: true,
      qbft: { blockperiodseconds: BLOCK_PERIOD, epochlength: 30000, requesttimeoutseconds: REQUEST_TIMEOUT },
    },
    nonce: '0x0',
    timestamp: '0x0',
    gasLimit: '0x1fffffffffffff',
    difficulty: '0x1',
    mixHash: '0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365',
    coinbase: '0x0000000000000000000000000000000000000000',
    alloc,
  },
  blockchain: { nodes: { generate: true, count: N } },
};
writeFileSync(join(out, 'qbftConfigFile.json'), JSON.stringify(qbftConfig, null, 2));
console.log(`wrote accounts.json and qbftConfigFile.json (N=${N}, block period ${BLOCK_PERIOD} s) in ${out}`);
if (process.argv.includes('--config-only')) process.exit(0);

// 3. Besu generates genesis.json (validator extraData) and the N validator keys
if (!generatedComplete()) {
  const r = spawnSync('docker', [
    'run', '--rm', '-v', `${out}:/data`, BESU_IMAGE,
    'operator', 'generate-blockchain-config',
    '--config-file=/data/qbftConfigFile.json', '--to=/data/networkFiles', '--private-key-file-name=key',
  ], { stdio: 'inherit' });
  if (r.error) { console.error(`could not run docker: ${r.error.message}`); process.exit(1); }
}
if (!generatedComplete()) { console.error(`besu operator failed: genesis.json or ${N} validator keys missing`); process.exit(1); }
console.log(`besu operator output OK (genesis.json + ${N} validator keys)`);

copyFileSync(join(nf, 'genesis.json'), join(out, 'genesis.json'));
const keyDirs = readdirSync(join(nf, 'keys')).sort();
const pubs = keyDirs.map((d, i) => {
  const nodeDir = join(out, `node${i + 1}`);
  mkdirSync(nodeDir, { recursive: true });
  copyFileSync(join(nf, 'keys', d, 'key'), join(nodeDir, 'key'));
  return readFileSync(join(nf, 'keys', d, 'key.pub'), 'utf8').trim().replace(/^0x/, '');
});
const bootnode = `enode://${pubs[0]}@${ip(0)}:30303`;
// Full mesh: every validator dials every other validator (static nodes, discovery off). Each university
// in a consortium knows the others' endpoints, and a fixed topology keeps runs comparable. (Pilot
// 2026-11-30: with discovery + one bootnode, N=10 stayed partially meshed: some nodes had 1 peer.)
const enodes = pubs.map((p, i) => `enode://${p}@${ip(i)}:30303`);
writeFileSync(join(out, 'static-nodes.json'), JSON.stringify(enodes, null, 2) + '\n');

// 3b. Spare node for scenario S4 (a university joins): node<N+1>, NOT a validator in the genesis. Its key is
//     derived deterministically (test only). It starts only with `docker compose --profile spare up`, syncs as a
//     full node from the validators (it dials them; validators accept the inbound connection) and becomes a
//     validator once a majority of validators vote it in (qbft_proposeValidatorVote).
const spareWallet = new Wallet(keccak256(toUtf8Bytes(`ccb-besu-spare-node-${N + 1}`)));
const spare = {
  index: N + 1,
  container: `ccb-besu${N + 1}`,
  address: spareWallet.address.toLowerCase(),
  enode: `enode://${spareWallet.signingKey.publicKey.slice(4)}@${ip(N)}:30303`,
  rpcHost: `http://127.0.0.1:${RPC_HOST_PORT(N)}`,
  rpcInNetwork: `http://${ip(N)}:8545`,
};
mkdirSync(join(out, `node${N + 1}`), { recursive: true });
writeFileSync(join(out, `node${N + 1}`, 'key'), spareWallet.privateKey);

// 4. docker-compose.yml: chain data stays inside the containers, so `down -v` gives a fresh chain
const service = (i, extra = '') => `  besu${i + 1}:
    image: ${BESU_IMAGE}
    container_name: ccb-besu${i + 1}
    cpus: ${CPUS}
    mem_limit: ${MEM}
    restart: "no"
    environment:
      BESU_OPTS: "-Xmx${HEAP}"
    volumes:
      - ./genesis.json:/config/genesis.json:ro
      - ./node${i + 1}/key:/config/key:ro
      - ./static-nodes.json:/config/static-nodes.json:ro
    command:
      - --data-path=/opt/besu/data
      - --genesis-file=/config/genesis.json
      - --node-private-key-file=/config/key
      - --p2p-host=${ip(i)}
      - --p2p-port=30303
      - --rpc-http-enabled
      - --rpc-http-host=0.0.0.0
      - --rpc-http-port=8545
      - --rpc-http-api=ETH,NET,QBFT,WEB3,ADMIN,TXPOOL
      - --host-allowlist=*
      - --rpc-http-cors-origins=all
      - --min-gas-price=0
      - --tx-pool-max-future-by-sender=${MAX_FUTURE_BY_SENDER}
      - --metrics-enabled
      - --metrics-host=0.0.0.0
      - --metrics-port=9545
      - --static-nodes-file=/config/static-nodes.json
      - --discovery-enabled=false
${extra}    networks:
      besu:
        ipv4_address: ${ip(i)}
    ports:
      - "${RPC_HOST_PORT(i)}:8545"
    labels:
      ccb.role: validator
      ccb.consensus: qbft
`;
// the spare: same image/limits, full sync from the first peer it finds, started only with --profile spare
const spareService = service(N, '      - --sync-mode=FULL\n      - --sync-min-peers=1\n')
  .replace('      ccb.role: validator\n', '      ccb.role: spare\n')
  .replace(`    restart: "no"\n`, `    restart: "no"\n    profiles: [spare]\n`);
writeFileSync(join(out, 'docker-compose.yml'), `# Generated by besu/scripts/gen-network.mjs - Besu QBFT, N=${N}, cpus/node=${CPUS}, mem/node=${MEM}, heap=${HEAP}
name: ccb-besu
networks:
  besu:
    name: ccb-besu
    ipam:
      config:
        - subnet: ${SUBNET}.0/24
services:
${Array.from({ length: N }, (_, i) => service(i)).join('')}${spareService}`);

writeFileSync(join(out, 'network.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  platform: 'besu', consensus: 'qbft', n: N, faultTolerance: Math.floor((N - 1) / 3),
  chainId: CHAIN_ID, image: BESU_IMAGE, blockPeriodSeconds: BLOCK_PERIOD, requestTimeoutSeconds: REQUEST_TIMEOUT,
  accounts: ACCOUNTS, maxFutureBySender: MAX_FUTURE_BY_SENDER,
  cpusPerNode: CPUS, memPerNode: MEM, heap: HEAP,
  validators: keyDirs, // validator addresses (key folder names)
  containers: Array.from({ length: N }, (_, i) => `ccb-besu${i + 1}`),
  rpcHost: Array.from({ length: N }, (_, i) => `http://127.0.0.1:${RPC_HOST_PORT(i)}`),
  rpcInNetwork: Array.from({ length: N }, (_, i) => `http://${ip(i)}:8545`),
  spare, // scenario S4: joins as validator N+1 (profile "spare")
}, null, 2) + '\n');
console.log(`docker-compose.yml + network.json written for ${N} validators`);
