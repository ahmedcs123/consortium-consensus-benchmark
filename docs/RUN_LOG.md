# Run log

Every smoke, pilot and measured run, every discarded run and every correction is recorded here.

| Date | Phase | Run / change | What happened | Action | Affects data? |
| --- | --- | --- | --- | --- | --- |
| 2026-11-28 | Generator check | configtxgen (Fabric 3.1.4) on generated configtx.yaml: raft and bft x N = 4, 7, 10 | 6/6 genesis blocks created; BFT block decoded: type BFT, 4 consenters, batch interval 1 s, SmartBFT options as configured | None | No |
| 2026-11-28 | Self-test (no Docker) | Generated network run as local processes (orderer/peer 3.1.4 binaries, same env as compose, ccaas chaincode with Node 22) | bft 4: first attempts failed — (a) stale processes from an earlier attempt held the ports; (b) `CORE_PEER_TLS_SERVERHOSTOVERRIDE` in bootstrap-channel.sh forced the first peer's name onto the second peer (TLS name mismatch at commit); (c) raft 4: approve hit `SERVICE_UNAVAILABLE -- no Raft leader` right after the join | (b) override removed; (c) orderer-submitting commands now retry while the ordering service elects a leader; command errors now printed without usage text | No (harness bugs, before any data) |
| 2026-11-28 | Self-test (no Docker) | After the fixes: bft 4, 7, 10 and raft 4, 7, 10 | 6/6 `SMOKE OK` (channel joined by all orderers as consenters, both peers joined, chaincode committed, one credential anchored and verified). Idle memory, bft 10: ~32 MB per orderer process, ~43 MB per peer (process RSS, not container) | Next: same smoke test in Docker Desktop on the laptop | No |
| 2026-11-28 | Smoke (Docker, laptop) | First `docker compose --profile tools build` | Base-image download from Docker Hub at ~14 KB/s (node:20-alpine 21/43 MB after 25 min); the plan needed ~310 MB (ubuntu, node-alpine, 121 MB Fabric archive, npm, orderer, peer) | Build cancelled. tools image now FROM hyperledger/fabric-peer:3.1.4 (pulled anyway) + 32.7 MB bundle (cryptogen, configtxgen, osnadmin v3.1.4 + jq 1.7.1, sha256 5da6d150…) copied to the laptop in 3 parts; chaincode image now FROM the node:22-bookworm-slim digest already cached from the exam study. Total download ~140 MB | No (before any data) |
| 2026-11-28 | Harness change | Download-light setup after the slow first build | Crypto material + genesis blocks pre-generated (Fabric 3.1.4 cryptogen/configtxgen) for bft/raft x 4/7/10 in `fabric/network/prebuilt/`; orderer joins moved to `osn-join.js` (Node built-ins, mTLS to the channel participation API) run in the cached node:22 image; peer CLI work runs in the fabric-peer image (no tools image, no jq, no osnadmin). Self-test (local processes, jq/osnadmin shadowed to fail if called): bft 4, bft 10, raft 4, raft 10 `SMOKE OK` | No (before any data) |
| 2026-11-30 | Harness fix | Prebuilt compose files | `build:` and `/scripts` paths were written relative to the generating machine's real path (symlinked output folder), so Docker looked for `C:\Users\...\attach\outputs\...` | Paths in the 6 prebuilt compose files corrected to `../../../`; `gen-network.js` now computes relative paths from real paths (checked: `../../chaincode/anchor` for the default output folder) | No (before any data) |
| 2026-11-30 | Smoke (Docker, laptop) | prebuilt/bft-4: build anchorcc (node:22 cached image, npm 31 s), up, osn-join.js, bootstrap-channel.sh | 4/4 orderers joined as consenter/active; both peers joined; chaincode installed, approved by Uni1MSP and Uni2MSP, committed; one credential anchored and verified: `SMOKE OK: consensus=bft N=4`. Idle `docker stats` right after: orderers 14.7–20.0 MiB, peers 23.5–24.3 MiB, chaincode 56.4 MiB, CPU < 3 % each | Next: bft-10 and raft-10 pilot (RAM/CPU headroom) | No (smoke only) |
| 2026-11-30 | Pilot (Docker, laptop) | prebuilt/bft-10 and prebuilt/raft-10, same steps as bft-4 | Both `SMOKE OK` (10/10 orderers consenter/active, chaincode committed, credential anchored and verified). Idle `docker stats` after the smoke test: bft-10 orderers 15.5–20.7 MiB each (sum ~180 MiB), peers 34–37 MiB, chaincode 60 MiB; raft-10 orderers 12.0–16.9 MiB each (sum ~137 MiB), peers 22–26 MiB, chaincode 60 MiB; whole Fabric network < 0.35 GB idle. Memory is not a constraint for Fabric at N = 10; behaviour under load still to be measured | Next: Besu generator for N validators, then the load generator | No (pilot, idle only) |
| 2026-11-30 | Pilot (Docker, laptop) | Besu QBFT N=10 (generalised gen-network.mjs, block period 1 s, cpus 1.0, mem 1536m, heap 1g, discovery + one bootnode) | Chain produced blocks at ~1 block/s from ~185 s after start and all nodes saw 10 validators, but `check-network` never passed (600 s timeout): peers stayed uneven (node1 9, nodes 3 and 4 only 1, others 7), i.e. partial mesh. After 10 min: ~490–517 MiB per node (~5 GB total), CPU 9.5–20 % per node idle, ~230 MB network in/out per node | Topology fixed: static-nodes.json full mesh, `--discovery-enabled=false` (same for every N). Note `besu operator` prints 'Output directory already exists' after writing files (known, same as exam study; output checked instead) | No (pilot) |
| 2026-11-30 | Pilot (Docker, laptop) | Besu QBFT N=7 (same settings, before the mesh fix) | `NETWORK OK` after 142.7 s (containers answer RPC after ~78 s, first block ~90 s); ~318–357 MiB and 25–32 % CPU per node right after readiness | Re-run N=7 and N=10 with the full-mesh topology; record host CPU count | No (pilot) |
| 2026-11-30 | Host | `docker info` | Docker Desktop (WSL2) sees 7 CPUs and 9.71 GiB RAM (10,429,632,512 bytes), not the laptop's full 16 GB | CPU and memory budget of the design must fit 7 CPUs / 9.7 GiB | Design input |
| 2026-11-30 | Pilot (Docker, laptop) | Besu QBFT N=10 and N=7 with full-mesh static nodes, discovery off | Both `NETWORK OK`: N=10 after 134.6 s (RPC up ~110–123 s, all nodes 9 peers at 127 s), N=7 after 91.7 s (all nodes 6 peers). Right after readiness (JVM warm-up): N=10 305–332 MiB and 49–97 % CPU per node; N=7 297–311 MiB and 70–96 % CPU per node | Topology fix confirmed. Earlier N=10 reading after 10 min idle: 10–20 % CPU per node, ~500 MiB | No (pilot) |
| 2026-11-30 | Design decision | CPU rule (chosen by the author) | Fixed 0.5 CPU quota per node for every N and both platforms (Besu validators; Fabric orderers, peers, chaincode) | Defaults in both generators set to 0.5; the 6 prebuilt Fabric compose files and besu qbft-7/qbft-10 regenerated/updated; rule added to 03_Experimental_Design.md | Design (before any data) |
| 2026-11-30 | Harness | Load generator (loadgen/) built and self-tested off the laptop | Open-loop schedule (tx i at i/rate), unique sha256 credential hash per tx, per-tx scheduled/submit/commit times + status, summary over the measurement window (throughput, latency p50–p99, send lag, block gaps, errors). Besu: Anchor.sol (solc 0.8.28, London, optimizer 200) pre-signed legacy tx with gas price 0 from 16 senders, round-robin to validators, inclusion seen by a block watcher on validator 1 (100 ms poll). Fabric: Fabric Gateway 1.13.0, two gateways (Uni1 and Uni2 users), commit status from the gateway peer. Self-tests: Fabric bft 4 (local processes) 20 and 50 tx/s, 0 failures, p50 639/848 ms; Besu adapter on a local Anvil chain (1 s blocks) 50 tx/s, 0 failures, p50 562 ms; duplicate anchors rejected and counted as failures on both platforms. Found: Fabric gateway fails with 'no combination of peers can be derived which satisfy the endorsement policy' until cross-org gossip converges after channel setup | Fabric adapter now probes each gateway with a real endorsed+committed transaction before the clock starts (readyMs recorded) | No (harness, before any data) |
| 2026-11-30 | Pilot load (laptop) | pilot-fabric-bft4-r50: Fabric SmartBFT N=4, 0.5 CPU/node, 50 tx/s, warm-up 20 s, measure 60 s | 3000/3000 committed, 0 failed, 0 timed out; latency p50 1940 ms, p95 4136 ms, p99 4881 ms; send lag p99 132 ms; gateway readiness 16.4 s. After the run: orderers ~65 MiB, peers 123–149 MiB, chaincode 72 MiB | Kept as pilot (not data) | No (pilot) |
| 2026-11-30 | Pilot load (laptop) | pilot-besu-qbft4-r50: Besu QBFT N=4, 0.5 CPU/node, 1 s block period, requesttimeoutseconds 2, 16 senders, 50 tx/s | Block production collapsed once load started: first block after 18 s, then gaps 6–23 s (19 blocks in ~136 s, up to 150 tx/block); 695 committed, 739 rejected 'Transaction nonce is too distant from current sender nonce' (per-sender pool limit, 16 senders x 250 tx), 1566 not committed within the 60 s drain; p50 87 s. All 4 validators at ~50 % CPU = the 0.5 quota | Diagnosis: QBFT round-change cascade (2 s round timeout too short for 0.5 CPU validators under load; the timeout doubles each failed round) plus an artificial sender limit. Fixes: requesttimeoutseconds = Besu default 10 s; 100 funded accounts, 64 senders; --tx-pool-max-future-by-sender=10000; generator moves an older-genesis folder aside instead of silently reusing it | No (pilot, harness/config before any data) |
| 2026-11-30 | Pilot load (laptop) | pilot-besu-qbft4-r50-v2: same as before with requesttimeoutseconds 10, 64 senders, max-future-by-sender 10000 | No rejections any more (0 failed), but 782 committed / 2218 not committed within the drain; p50 67 s. Blocks every 3.1–6.7 s (p50 4.3 s) instead of 1 s, already in the first blocks of the run, with few tx per block at first (10, 9, 6, 3 ...) rising to ~100. After the run validators 3, 4 at ~48 % CPU, 1, 2 at ~18 % | Open question: is Besu CPU-bound at 0.5 CPU/node? Diagnostic runs: (a) cpus 1.0 at 50 tx/s, (b) cpus 0.5 at 20 tx/s. Also noted: under the 0.5-CPU-per-container rule Fabric N=4 gets 3.5 CPUs in total (4 orderers + 2 peers + chaincode) but Besu N=4 only 2.0, although a Besu validator does the work of both an orderer and a peer — fairness of the CPU rule to be revisited | No (pilot) |
| 2026-11-30 | Diagnostic (laptop) | diag-besu-qbft4-cpu1-r50 (1.0 CPU/node, 50 tx/s) and diag-besu-qbft4-cpu05-r20 (0.5 CPU/node, 20 tx/s) | Both: every transaction committed by the end of the drain (3000/3000 and 1200/1200, 0 failed), but latency grew all run long: p50 37.7 s / p95 69.5 s (1 CPU, 50 tx/s) and p50 50.6 s / p95 86.2 s (0.5 CPU, 20 tx/s). On-chain block timestamps 3–4 s apart (max 7 and 12 s) although the block period is 1 s, and blocks were small at first (~14 tx/block at 1 CPU, ~6 at 0.5 CPU) while the backlog grew, i.e. the network commits far fewer tx per second than offered and the queue builds up. Watcher observed blocks ~2–3 s after their on-chain timestamp (second-resolution timestamp + RPC delay on a busy node) | Next: read Besu's own 'Produced/Imported block ... in X s' log lines under load to see whether block building/import time is the bottleneck, before deciding the CPU rule | No (diagnostic) |
| 2026-11-30 | Diagnostic (laptop) | diag-besu-qbft4-cpu1-r20: Besu QBFT N=4, 1.0 CPU/node, 20 tx/s + Besu block logs | Healthy: 1200/1200 committed, 20 tx/s, latency p50 1263 ms, p95 3420 ms, p99 4211 ms; one block per second with ~20 tx and 4–17 pending. Besu 'Produced' timings for 20-tx blocks: total 0.43–0.93 s, of which blockImported 382–521 ms and txsSelection 20–320 ms, i.e. ~20–25 ms of CPU per transaction to execute and persist on a 1-CPU validator. Conclusion: a Besu validator does execution + persistence + consensus in one process and is CPU-bound by block import; at 1 CPU its 1-s blocks fill at roughly 40 tx/s at most, at 0.5 CPU at roughly half that, which explains the earlier collapses (backlog + slow, small blocks). The 0.5-CPU-per-container rule therefore gives Besu about half the CPU of Fabric for the same N | CPU rule to be redefined as an equal TOTAL CPU budget per configuration for both platforms (proposal) | No (diagnostic) |
| 2026-11-30 | Design decision | CPU rule revised (chosen by the author) | Equal total CPU budget per configuration for both platforms, B(N) = 0.5 x (N + 3): Fabric 0.5 per container (N orderers + 2 peers + chaincode); Besu B(N)/N per validator (0.875, 0.714, 0.65 for N = 4, 7, 10) | besu/gen-network.mjs default CPUs now B(N)/N; qbft-4 compose regenerated (0.875); 03_Experimental_Design.md updated | Design (before any data) |
| 2026-11-30 | Pilot sweep (laptop) | N=4, equal CPU budget (Besu 0.875 CPU/validator; Fabric 0.5/container), 20/40/60 tx/s x 60 s, one network per platform, runs back to back | Besu QBFT: r20 p50 1301 / p95 5639 ms; r40 1795 / 2927 ms; r60 6776 / 15049 ms (all committed, latency rising through the run = above capacity). Fabric SmartBFT: r20 783 / 1277 ms; r40 1099 / 1665 ms; r60 2243 / 3162 ms (stable), client send lag p99 161 ms at 60 tx/s. Per-10 s bins: Besu r20 (first load after start) p50 6.6–7.0 s for the first ~30 s, then 0.9–1.2 s = JVM warm-up of a freshly started Besu network | Design changes: (1) warm-up excluded from measurement raised to 60 s for every run (fresh network per run); (2) capacity defined operationally (highest offered rate with >= 99 % committed and no upward latency trend: median of the last third <= 1.2 x the first third); (3) approx. capacities at N=4: Besu 40–60 tx/s, Fabric > 60 tx/s | No (pilot) |
| 2026-11-30 | Harness | Scheduler harness/scripts/run-schedule.mjs + sampler harness/src/docker-stats.mjs (method copied from the exam study's validated sampler; now also keeps per-second CPU/memory/network series) | Per run: fresh network (compose down -v / up; Fabric osn-join + bootstrap with SMOKE check; Besu gen-network (idempotent) + readiness + deploy), optional netem profile on every consensus/peer container (W1 20 ms +- 5 ms normal, 0.1 % loss; W2 80 ms +- 20 ms, 1 % loss; verified with tc qdisc show), 1 s resource sampling incl. the load-generator container, load generator, teardown. Writes <id>.run.json (steps, timings, netem check, resources over the measurement window, harness file hashes, image IDs, validity checks: client send lag p99 < 500 ms, 0 sampler errors) and schedule-log.jsonl; --resume skips runs already ok. Dry run of plan pilot-2 on the device VM: all commands generated as intended (rmSync skipped in dry runs) | Next: pilot-2 on the laptop (N=10 headroom for both platforms + one W1 netem run) | No (harness) |
| 2026-11-30 | Pilot (scheduler, laptop) | plan pilot-2: 4 runs, unattended, 4/4 status ok, 0 sampler errors, client send lag p99 7–46 ms | Besu QBFT N=10 (0.65 CPU/validator), 20 tx/s: 7.67 tx/s committed in the window, 740 not committed in the drain, p50 64.5 s; every validator at 0.59–0.60 cores (~91 % of its quota) during the window, ~400 MiB each; total containers 6.07 cores of the 7 Docker CPUs; blocks every 2–5 s with 0–84 tx. Fabric SmartBFT N=10: 20 tx/s, p50 1050 / p95 1632 ms, orderers ~0.11 cores each, peers ~0.36, chaincode 0.20, total 2.41 cores. Fabric Raft N=10: 20 tx/s, p50 755 / p95 1218 ms. Fabric SmartBFT N=4 with W1 netem (20 +- 5 ms, 0.1 % loss, verified on all 6 containers): 20 tx/s, p50 1506 / p95 2065 ms (vs 783 / 1277 ms at W0 in the sweep) | Interpretation (to be confirmed by the capacity sweep): every Besu validator re-executes and persists every transaction, so per-validator CPU does not fall as N grows, while in Fabric only the 2 endorsing peers execute and orderers stay light; under an equal total CPU budget Besu's capacity therefore falls with N. Threat noted: at N=10 the Besu containers use ~6.1 of 7 host CPUs | No (pilot) |

## 2026-11-30 — Fault injection added (S1 / S2 / S3)

Code changes (additive; S0 runs behave exactly as before):
- loadgen/src/run.mjs: new command `leader --platform fabric|besu --net /net` (prints `LEADER {...}`); the `run` command now also writes `<id>.started.json` (start, measureStart, end) so the scheduler can time the fault.
- loadgen/src/fabric.mjs: `fabricLeader()` reads `consensus_BFT_is_leader` / `consensus_etcdraft_is_leader` for the channel from each orderer's operations port 8443.
- loadgen/src/besu.mjs: `besuLeader()` returns the proposer of the latest block and the expected next proposer (QBFT round robin over sorted validators). Client failover: if a validator endpoint does not answer, the transaction is sent to the next endpoint and the failed one is skipped for 10 s (RPC rejections are not resent).
- harness/scripts/run-schedule.mjs: run fields `scenario` (S0 default), `injectAfter` (30 s after measureStart), `partitionS` (60 s).
  - S1: docker kill one non-leader consensus node (never besu1 = block watcher, never Fabric peers).
  - S2: kill the leader (Fabric: is_leader = 1; Besu: the next proposer, re-queried until it is not besu1).
  - S3: isolate k = floor((N-1)/3) non-leader nodes with netem loss 100 % for partitionS, then restore the W profile.
  - Recorded: fault {targets, leaderBefore, leaderAfter, injectedAtMs, healedAtMs}; recovery {preFaultLatencyMedianMs, outageS (longest second-run with zero commits after injection, within offered window), timeToRecoverS, timeToRecoverAfterHealS, failedAfterInjection}.
  - TTR rule: first second ≥ injection (S1/S2) or heal (S3) from which, for 10 consecutive seconds, transactions submitted in each second have median latency ≤ 1.5 × the pre-fault median (30 s before injection) and none failed. Counted by submission time so the backlog catch-up burst does not hide the outage.
  - Killed targets are excluded from the sampler-error check.
- Local test (Fabric SmartBFT N=4, leader kill at 20 tx/s, processes on loopback): outage 23 s, TTR 23 s, 0 failed.
- New plan harness/plans/pilot-3-faults.json (7 runs, N=4, 20 tx/s, W0). Dry run OK.

## 2026-12-01 — pilot-3 (faults) results and a client-failover bug

Fabric (N=4, 20 tx/s, W0): SmartBFT S1 outage 1 s / TTR 4 s; S2 (leader kill) outage 27 s / TTR 29 s, p95 23 s; S3 (isolate 1 non-leader orderer 60 s) outage 22 s / TTR 69 s (7 s after heal), p95 37 s; Raft S2 outage 5 s / TTR 5 s, 17 failed submissions.
Note: isolating a non-leader SmartBFT orderer stalled commits longer than killing it (silent loss vs connection refused) - to be examined.

Besu runs invalid for recovery: exactly 1/4 of the transactions after the fault failed with "send: This operation was aborted" (the ones routed to the dead endpoint). Cause: in submit() a timeout/abort was taken for an RPC rejection because an AbortError also carries a numeric .code, so no failover happened; the failed nonces then left gaps and later transactions of the same senders never committed (timedOut).
Fix (loadgen/src/besu.mjs): rpc() marks JSON-RPC error answers with e.rpc = true; submit() fails over on any non-rpc error, skips the endpoint 30 s; send timeout 8 s -> 4 s. Not used in S0 runs (no endpoint fails).
Scheduler log timestamps now in the laptop's local time (were UTC).
Repeat: harness/plans/pilot-3b-besu-faults.json (3 Besu runs).

## 2026-12-01 — pilot-3b (Besu faults after the failover fix)

- S1 (kill non-leader besu2): 0 failed, 0 timed out (fix works). Outage 12 s; afterwards the median latency oscillates 3.5-8 s per 10-s bin (pre-fault ~1.0 s) and never returns to normal while the node is down -> TTR = none. Interpretation: QBFT rotates the proposer; whenever the dead validator's turn comes the round times out (requesttimeout 10 s) before a round change.
- S2 (kill next proposer besu3): NOT USABLE - the network was already degraded before the fault (median latency 24-50 s, block 53 at injection vs ~98 in the other runs); TTR = 0 s is an artifact of the relative criterion. Repeat in pilot-3c (2 runs).
- S3 (isolate besu2 60 s): during the partition the client failed over (few failures); after the heal 85 transactions never committed and 1 was rejected with "Initial sync is still in progress": the healed node accepted transactions while resyncing that were never included, leaving nonce gaps. TTR = none.
- Added to the scheduler: pre-fault health gate (recovery.baselineOk = pre-fault median latency <= maxPreFaultP50Ms, default 3000 ms; console WARNING otherwise).

## 2026-12-01 — pilot-3c (Besu S2 repeated twice)

- Both baselines healthy (pre-fault median 1.27 s and 1.34 s, gate passed) - so p3b S2 was a one-off bad start, not a systematic problem. Keep the gate; a run that fails it is repeated.
- r1: outage 12 s, 0 failed, TTR none. r2: outage 13 s, TTR none; 1 rejection "Initial sync is still in progress" 10 s BEFORE the fault, after which one sender was blocked by the nonce gap (31 timeouts, one every ~3.2 s).
- Besu S1 and S2 behave the same (outage 12-13 s, then periodic stalls whenever the dead validator's proposer turn comes, never back to baseline while it is down): with a rotating proposer, "the leader" is just the next validator in line.
- Fix (loadgen/src/besu.mjs): the rejection "Initial sync is still in progress" is treated as a transient endpoint state -> fail over to the next endpoint (no other rejection is resent). Needs `docker build -t ccb/loadgen:1.0 loadgen` before the next runs.

## 2026-12-01 — Membership scenarios added (S4 join, S5 leave)

Design
- S4 (a university joins): the spare node (Fabric orderer<N+1>, Besu node<N+1>) is started during set-up, before the load
  (Besu: syncs as a full node; Fabric: orderer up but not on the channel). At measureStart + 30 s the consortium admits it:
  - Fabric: channel config update adding it to the consenter set + endpoints (signed by the orderer org admin), then the
    new orderer joins with the new config block (participation API) and onboards; recorded: reconfigS (update committed),
    catchUpS (its channel height reaches the others').
  - Besu: every validator calls qbft_proposeValidatorVote(spare, true); recorded: reconfigS (validator set shows it).
- S5 (a university leaves): the highest-numbered non-leader node (never besu1) is removed by config update / vote, then
  stopped (docker stop) once the change is in effect.
- Impact on the running workload: same outage / TTR metrics as S1-S3 from the injection time.

Code (additive; S0-S3 unchanged except teardown)
- fabric/scripts/prebuild-membership.py (new): per prebuilt network, spare orderer crypto via `cryptogen extend` (CAs
  unchanged, verified) and unsigned config-update envelopes add-orderer<N+1>.tx / remove-orderer<K>.tx computed with
  configtxlator against the genesis config; consenter values, BFT BlockValidation policy and endpoints are taken from a
  configtxgen block for the new membership. Built for all six prebuilt networks (membership/ + crypto, copied to the laptop).
- fabric/scripts/membership.sh (new, tools container): peer channel update + wait for the new config block.
- fabric/scripts/osn-join.js: optional JOIN_HOSTS / JOIN_BLOCK (defaults unchanged).
- prebuilt docker-compose.yml (6 files): spare orderer service appended with `profiles: [spare]` (not started by `up`).
- besu/scripts/gen-network.mjs: spare node<N+1> (deterministic test key, compose profile spare, --sync-mode=FULL
  --sync-min-peers=1), network.json `spare`.
- loadgen: `member` (Besu vote + wait + discard votes) and `heights` (Fabric ledger heights) commands; besuLeader maps the
  spare's address.
- harness/scripts/run-schedule.mjs: S4/S5 dispatch, spare start for S4, teardown `docker compose --profile spare down -v`
  (also used for S0-S3: removes nothing extra there).

Local verification (processes, not Docker)
- Fabric SmartBFT 4 -> 5: update committed, orderer5 onboarded (cluster size 5), 600/600 tx at 20 tx/s after the join.
- Fabric SmartBFT 4 -> 3 (remove orderer4): accepted by Fabric 3.1.4; 600/600 tx afterwards.
- Fabric Raft 4 -> 5 and Raft remove orderer4: both OK, no failed tx.
- Besu QBFT 4 -> 5 (Besu 26.10.0 locally, Java 25): vote effective 4.3 s after voting; spare proposes 1 in 5 blocks.
  Remove besu4: effective 4.4 s. No failed tx.

Deviation (to record in DEVIATIONS): during S4 the spare node adds one node's CPU quota (0.5 core Fabric; B(N)/N Besu)
on top of the equal budget B(N) - the joining university brings its own node.
Plan: harness/plans/pilot-4-membership.json (6 runs, N=4). Needs `docker build -t ccb/loadgen:1.0 loadgen` first.

## 2026-12-01 — pilot-4 (membership) results, N=4, 20 tx/s, W0 — all 6 runs OK, all baselines healthy

| run | reconfig s | catch-up s | outage s | TTR s | failed | note |
|---|---|---|---|---|---|---|
| Fabric BFT S4 (orderer5 joins) | 5.5 | 16.0 | 2 | 12 | 0 | p95 in 60 s after: 1.8 s (pre p50 0.78 s) |
| Fabric BFT S5 (orderer4 leaves) | 4.9 | - | 2 | 7 | 0 | |
| Fabric Raft S4 | 3.1 | 12.6 | 1 | 9 | 14 | 14 x "ABORTED: unsuccessful response from orderer" right after the join: the new endpoint is advertised before the orderer has caught up |
| Fabric Raft S5 | 3.2 | - | 1 | 4 | 1 | 1 x DEADLINE_EXCEEDED (tx sent to the leaving orderer) |
| Besu S4 (besu5 voted in) | 7.2 | (synced before) | 4 | 31 | 0 | p95 in 60 s after: 4.6 s; new validator proposes |
| Besu S5 (besu4 voted out) | 6.8 | - | 0 | 0 | 0 | latency lower afterwards (3 validators; total CPU also lower - budget caveat) |

Reading: membership changes are cheap on all three (seconds), unlike crashes on Besu. Raft's join leaks errors to clients;
BFT and QBFT do not. Besu S4 has the longest disturbance (TTR 31 s).

## 2026-12-01 — Main experiment prepared (pre-registration v1.0)

- docs/PREREGISTRATION.md v1.0: RQs, hypotheses H1-H7, design (phases 1a capacity sweep, 1b steady, 2 faults, 3 membership,
  4 sensitivity; ~936 runs incl. full sweep, fewer with sweep early stop), outcome definitions, repeat rules, analysis plan.
- docs/DEVIATIONS.md created (empty).
- harness/scripts/run-schedule.mjs: operational-capacity rule per run (checks.capacityOk, rec.stability: >= 99 % committed
  and last-third / first-third median latency <= 1.2), checked on the pilot data (Besu qbft4 60 tx/s: trend x1.74 -> beyond;
  Besu qbft10 20 tx/s: success 0.38 -> beyond; all Fabric pilot runs within); sweep early stop by `sweepGroup`; automatic
  repeats (`autoRepeat`, ids <id>-rep1/-rep2) for harness errors and failed pre-fault gate.
- harness/scripts/plan-gen.mjs (new): generates the phase plans, randomised (seed 20261201), split into ~10-h batches.
- harness/scripts/capacity.mjs (new): capacity per cell from the 1a runs -> results/capacity.json.
- Generated harness/plans/main/1a-capacity-b01.json (144 runs) and -b02.json (72 runs); dry run OK.

## 2026-12-02 — Phase 1a batch 1 done; deviation D1

- 1a-capacity-b01: 87 runs executed over 2 sessions (stopped 2026-12-01 15:43, resumed 12-02 09:08), 0 errors, 57 rates skipped above capacity.
- Deviation D1 (docs/DEVIATIONS.md): capacity additionally requires p95 <= 2 x p95 at 5 tx/s of the same cell.
  harness/scripts/capacity.mjs computes both (capacity, capacityStabilityOnly). Batch b02 started with the same sweep.
- Note: the ladder is coarse at the low end (5 -> 10 -> 20): with D1, Besu N=7/10 capacities are 5-10 tx/s; finer
  resolution there is not part of the design (limitation).

## 2026-12-03 — Phase 1a complete (27 cells); deviation D2

- 1a-capacity-b02: 47 runs, 0 errors, 25 skipped above capacity. Phase 1a total: 134 runs executed.
- Capacities (D1 rule, tx/s; W0/W1/W2): Besu N=4 20/20/20, N=7 5/5/10, N=10 5/5/5; Raft N=4 60/40/20, N=7 60/40/10,
  N=10 60/40/10; SmartBFT N=4 40/30/10, N=7 40/30/10, N=10 10/30/10.
- Besu capacity hardly depends on the network profile (CPU-bound); Fabric capacity drops strongly under W2.
- D2: re-sweep (2 more sweeps) of rows Besu N=7 and SmartBFT N=10 (non-monotone in W); plan harness/plans/main/1a-resweep-b01.json.

## 2026-12-04 — D2 re-sweeps done; capacities fixed; phase 1b plans generated

- 1a-resweep-b01: 50 runs, 0 errors, 46 skipped above capacity.
- Final capacities after D2 (median of 3 sweeps): Besu N=7 W0/W1/W2 = 5/10/10 (sweeps 5,5,10 / 5,10,10 / 10,10,10);
  SmartBFT N=10 = 40/20/10 (sweeps 10,40,40 / 30,10,20 / 10,10,10). Besu N=7 stays near the 5-10 boundary in every profile.
- Check of the D1 bound: two Besu N=7 sweeps had an unhealthy lowest-rate run (p95 17.8 s, 19.5 s at 5 tx/s), which makes
  the relative bound loose (35.6 s, 39 s). Effect on final values: none (besu-7-W0 s3 failed at 10 tx/s by the stability
  rule anyway; besu-7-W2 s3 would give 5 instead of 10 with a tight bound, median of 5/10/10 is still 10). Reported as a limitation.
- results/capacity.json frozen as results/capacity.final-phase1a.json.
- Phase 1b plans generated from it (operating point = round(0.7 x capacity)).

## 2026-12-05 — Phase 2 (faults) plans generated

- From results/capacity.json (= capacity.final-phase1a.json): 2-faults-b01..b03, 270 runs, W1, operating point 70 % of the W1 capacity. Dry run OK.

## 2026-12-08 — Phase 2 complete; phase 4 cells chosen by the pre-registered rule

- Phase 2 (faults): 270 runs, all ok (2 automatic repeats after a failed pre-fault gate).
- Median outage per arm x N over S1-S3 (last valid record per run): SmartBFT N=7 31 s, N=4 30 s, N=10 28 s; Besu 12 s at every N;
  Raft 6 s at every N. Rule (pre-registration section 4): the 2 cells with the longest median outage -> fabric-bft-7, fabric-bft-4.
- Generated harness/plans/main/4-sensitivity-b01.json (60 runs, W2, S1-S3). Dry run OK.

## 2026-12-08 — Phase 3 complete; phase 4 gate problem (D3)

- Phase 3: 120 runs ok; 1 harness error ('Unexpected end of JSON input': start marker read while being written) repeated automatically.
- Phase 4: fixed 3000 ms pre-fault gate rejected every W2 run (healthy W2 p50 ~3.6 s) -> 2 repeats each for runs 1-14. Plan patched with per-run maxPreFaultP50Ms (D3); restart with --resume.

## 2026-12-09 — All phases complete

- Phase 4: 60 runs ok (runs 1-14 executed under the old 3000 ms gate with 2 repeats each; 15-60 under D3).
- Data collection finished: phases 1a (+D2 re-sweeps), 1b, 2, 3, 4.
