# Pre-registration — Consortium Consensus Benchmark (main experiment)

Version 1.0, 2026-12-01, written before any main-experiment run. The design is fixed by this document and by the
plan generator `harness/scripts/plan-gen.mjs` (same commit). Any later change is logged in `docs/DEVIATIONS.md`
with date, reason and affected runs. Pilot runs (ids `pilot-*`, `p2-*`, `p3*-*`, `p4-*`, `sweep-*`, `diag-*`)
served only to build and debug the harness and to form the hypotheses below; they are **excluded** from all analyses.

## 1. Research questions
- RQ1 How do capacity and latency scale with consortium size N under different inter-institution networks?
- RQ2 How do the protocols behave under a node crash, a leader crash and a minority partition, and how fast do they recover?
- RQ3 What does a membership change (a university joins / leaves) cost in completion time and disruption?
- RQ4 Which protocol should a university consortium choose for given requirements (decision framework built from RQ1–RQ3)?

## 2. Hypotheses (directional; formed from the pilots, stated before the main runs)
- H1 Under an equal total CPU budget, Besu QBFT capacity falls with N more steeply than Fabric (Raft and SmartBFT),
  because every QBFT validator executes every transaction while Fabric executes on the 2 endorsing peers only.
- H2 At every N and W, Fabric Raft has capacity >= Fabric SmartBFT and lower median latency.
- H3 WAN profiles (W1, W2) raise latency on all arms; the relative increase is larger for the BFT protocols
  (QBFT, SmartBFT; more message rounds per block) than for Raft.
- H4 After the crash of a non-leader consensus node (S1), both Fabric arms return to baseline latency (TTR <= 15 s),
  whereas Besu QBFT does not return to baseline while the node is down (TTR right-censored), because the crashed
  validator keeps its turn in the proposer rotation and each such round waits for the round timeout.
- H5 After a leader crash (S2), Raft recovers faster than SmartBFT (median TTR Raft < SmartBFT).
- H6 Isolating a non-leader SmartBFT orderer (S3) stalls commits longer than crashing it (S1) at the same N.
- H7 Membership changes (S4, S5) take effect within 15 s on every arm; on Raft a join produces client-visible failed
  transactions, on the BFT arms it does not.
Hypotheses are tested; results contrary to them are reported in the same detail.

## 3. Systems and environment (pinned)
- Hyperledger Besu 26.10.0 (image digest in `besu/scripts/gen-network.mjs`), QBFT, block period 1 s, request timeout 10 s.
- Hyperledger Fabric 3.1.4: orderers (etcdraft or BFT), 2 peers (Uni1, Uni2), chaincode-as-a-service (Node, fabric-shim 2.5.8),
  batch timeout 1 s, max 500 tx/block. SmartBFT leader rotation off (DecisionsPerLeader 0).
- Workload WL-A: credential anchoring, one write per transaction (32-byte hash + issuer + metadata); identical logic in
  Solidity (`loadgen/contracts/Anchor.sol`, solc 0.8.28) and chaincode (`fabric/chaincode/anchor`).
- Load generator: open loop, fixed rate, pre-scheduled send times, in its own container (`loadgen`, node:22 digest pinned).
- One laptop (Core i7, 16 GB, Windows + Docker Desktop: 7 CPUs, 9.7 GiB). Equal total CPU budget per N:
  B(N) = 0.5 (N + 3) cores (Fabric 0.5 per container; Besu B(N)/N per validator). Exception: the spare node in S4
  adds one node's quota (the joining university brings its own node).
- Network profiles (tc netem on every node's interface): W0 none; W1 20 ± 5 ms, 0.1 % loss; W2 80 ± 20 ms, 1 % loss.

## 4. Design
Arms: P1 Besu QBFT, P2 Fabric Raft, P3 Fabric SmartBFT. N = number of consensus nodes ∈ {4, 7, 10}.

| Phase | Cells | Runs per cell | Runs |
|---|---|---|---|
| 1a Capacity sweep: arm × N × W, S0, ladder 5, 10, 20, 30, 40, 60, 80, 100 tx/s, ascending, stop at first rate beyond capacity | 27 | 1 per rate | ≤ 216 |
| 1b Steady state: arm × N × W, S0 at 70 % of the cell's capacity | 27 | 10 | 270 |
| 2 Faults: arm × N × {S1, S2, S3}, W1, 70 % of the W1 capacity | 27 | 10 | 270 |
| 3 Membership: arm × N∈{4, 7} × {S4, S5}, W1, 70 % of the W1 capacity | 12 | 10 | 120 |
| 4 Sensitivity: the 2 cells with the longest median outage in Phase 2, under W2, S1–S3 | 6 | 10 | 60 |

Every run starts from a fresh network (all containers and volumes removed). Run order is randomised within each
phase (seeded, `plan-gen.mjs --seed 20261201`); in 1a the cell order is randomised and rates ascend within a cell.
Run k of a cell uses load-generator seed k. Timing: 1a warm-up 60 s, measured 90 s, drain 30 s; other phases warm-up
60 s, measured 120 s, drain 60 s; faults / membership changes at 30 s into the measured window; S3 partition 60 s.

Scenarios: S0 steady; S1 crash (docker kill) of the highest-numbered node that is neither the leader nor the next
proposer (never Besu validator 1, which hosts the block watcher); S2 crash of the leader (Fabric: is_leader metric;
Besu: next proposer); S3 isolation (netem loss 100 %) of f = ⌊(N−1)/3⌋ such non-leader nodes for 60 s, then heal;
S4 a spare node (started before the load) is admitted by channel config update + join (Fabric) or validator vote
(Besu); S5 the highest-numbered non-leader node is removed by config update / vote, then stopped.

## 5. Outcomes (definitions as implemented in `harness/scripts/run-schedule.mjs`)
- Within capacity (per run): ≥ 99 % of the transactions scheduled in the measured window committed, AND the median
  latency of those scheduled in the last third of the window ≤ 1.2 × that of the first third.
- Capacity (per cell, 1a): highest ladder rate within capacity with every lower rate also within capacity.
- Latency: submit → commit observed by the client (Fabric: commit status; Besu: block containing the receipt);
  p50, p95, p99 over the measured window. Throughput: committed transactions per second of the window.
- Outage: longest run of 1-s bins with zero commits after the injection, within the offered window.
- TTR: seconds from injection (S3: also reported from heal) to the first second from which, for 10 consecutive
  seconds, transactions submitted in each second have median latency ≤ 1.5 × the pre-fault median (30 s before the
  injection) and none failed. No such second before the end of the window → right-censored at the window end.
- Reconfiguration time: injection → change in effect (Fabric: new config block delivered; Besu: validator set changed);
  catch-up (Fabric S4): injection → new orderer's channel height equals the others'.
- Failed / timed-out transactions after the injection. Resources: CPU cores and memory per container (1-s sampling).

## 6. Run validity and repeats (decided in advance)
- A run is repeated (same id suffix `-rep1`, `-rep2`, at most 2 repeats) if: the harness reports an error; or
  (S1–S5) the pre-fault health gate fails (pre-fault median latency > 3000 ms). The original record is kept and
  marked excluded; the repeat is used. If both repeats fail, the cell reports the failure as an outcome.
- Runs with client send-lag p99 ≥ 500 ms are kept but flagged; if > 10 % of a cell is flagged, the cell is reported
  as client-limited.
- No other exclusion. No outlier removal.

## 7. Analysis plan
- Descriptives per cell: median, mean, 95 % bootstrap CI (10,000 resamples), CV.
- RQ1: capacity per cell (1a, single sweep; reported with the sustained throughput and latency at that rate);
  1b latency: Kruskal–Wallis across arms per (N, W), Dunn post hoc with Holm correction, Cliff's δ; interactions
  arm × N and arm × W with Aligned Rank Transform ANOVA. H1 by the slope of capacity over N per arm; H3 by the ratio
  of W1/W2 to W0 median latency per arm (bootstrap CI of the ratio difference).
- RQ2/RQ3: outage, TTR, reconfiguration time and failed transactions per cell; TTR with censoring: Kaplan–Meier
  median and log-rank tests between arms (Holm); outage and reconfiguration time with Kruskal–Wallis/Dunn/Cliff's δ.
- α = 0.05 after Holm correction within each family (per phase). Effect sizes reported for every comparison.
- All analysis code reads only `results/raw` and is run end-to-end by one script; raw per-transaction logs, run records
  and resource samples are archived with the paper.

## 8. Decision framework (RQ4)
Built after the measurements from the outcomes above (capacity, latency, recovery, membership cost, fault model
BFT vs CFT, resources), with criteria aligned with Švarcmajer et al. 2026; the mapping from measurements to
recommendations is documented separately and does not change the analyses above.

## 9. Known limitations (stated in advance)
Single host (no real WAN; netem emulation); 2 Fabric peers fixed for every N; one workload type; Besu QBFT only
(no IBFT 2.0); the spare-node CPU exception in S4; capacity from a single sweep per cell.
