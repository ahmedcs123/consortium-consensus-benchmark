# Pre-registration addendum — post-review experiments (R1–R3)

Version 1.1 · written 2026-12-10, **before any of these runs was started**.
The main pre-registration (v1.0) and its analysis are unchanged; R1–R3 are reported in a separate subsection as post-hoc, review-driven experiments, never pooled with the 904 main runs.

## Why
A strict internal review of the manuscript raised three questions that the main design cannot answer:

| Reviewer point | Question | Experiment |
|---|---|---|
| 1 | Is QBFT's capacity loss with N (H1) a property of the protocol, or of the per-validator CPU share shrinking under the fixed total budget B(N) = 0.5(N+3)? | R1 |
| 2 | Are the recovery differences (H5) a property of the protocols, or of their default timeout settings? | R2 |
| 10 | Do the cross-arm latency comparisons (H2/H3) hold when all arms carry the same offered load instead of each arm's own operating rate? | R3 |

## Code changes (additive; defaults reproduce the main experiment byte for byte)
- `fabric/scripts/gen-network.js`: new optional flags `--bft-complain-timeout`, `--bft-viewchange-timeout`, `--raft-election-tick` (defaults 20s, 20s, 10 = main values). Checked: with defaults the generated configtx.yaml, crypto-config.yaml, docker-compose.yml, network.env and network.json are identical to the main experiment's.
- `harness/scripts/run-schedule.mjs`: optional run fields `variant` and `genArgs`. A run with a variant uses its own network folder (`prebuilt/<consensus>-<n>-<variant>` or `besu/network/qbft-<n>-<variant>`); runs without a variant are unchanged (dry runs of all main plans compared).
- `harness/scripts/plan-review.mjs`: generates the three plans below (seed 20261210, `autoRepeat` 2), never overwriting an existing file.
- New prebuilt networks: `fabric/network/prebuilt/bft-7-tuned`, `raft-7-tuned`.

## R1 — per-validator CPU held constant (QBFT)
- QBFT, N = 4 and 7, W0, every validator limited to 0.65 core (the N = 10 value of the main design; total budget then grows with N).
- Capacity sweep 5→40 tx/s as in Phase 1a (60/90/30 s), three sweeps per N, median of the three (as D2). N = 10 is the main experiment's own value.
- **H1b:** if the loss is protocol-driven, sustained capacity still falls from N = 4 to N = 10 by at least 25 % with per-validator CPU held at 0.65 core. If capacity stays within ±10 % across N, the loss in H1 is attributed to the shrinking per-validator share and H1 is reworded as a statement about a fixed total budget.

## R2 — shorter failover timeouts (N = 7, W1)
| Arm | Main value | R2 value | Fault | Rate |
|---|---|---|---|---|
| Fabric Raft | ElectionTick 10 × 500 ms = 5 s | ElectionTick 4 = 2 s | S2 leader crash | 28 tx/s |
| Fabric SmartBFT | RequestComplainTimeout 20 s, ViewChangeTimeout 20 s | 5 s, 5 s | S2 leader crash | 21 tx/s |
| Besu QBFT | request timeout 10 s | 5 s | S1 validator crash | 7 tx/s |

10 runs per arm, randomised order; phases 60/120/60 s, fault 30 s into measurement; TTR as in the main analysis (censored at 90 s).
- **H5b (Raft):** median TTR falls with the election timeout (expected about 2–3 s).
- **H5c (SmartBFT):** median TTR falls well below the main 28–34 s; we predict below 15 s.
- **H5d (QBFT):** per-rotation stalls shorten with the request timeout; the recovery/censoring pattern is reported as found.
- Test: each arm against its main-experiment cell (N = 7, W1, same scenario), Mann–Whitney U on TTR, Holm over the three arms; Cliff's δ reported. Pre-fault throughput and p50 latency are also compared, to check that shorter timeouts do not cost steady-state performance (no false view changes counted from the logs).

## R3 — common offered load
- All three arms at 4 tx/s (below every arm's sustained capacity in every main cell), S0, N ∈ {4, 10} × W ∈ {W0, W2}, 5 runs per cell = 60 runs; phases 60/120/60 s.
- **H2b/H3b:** the ranking of arms by p50 and p95 latency within each N × W cell is the same as in the main experiment. Kruskal–Wallis per cell with Dunn–Holm post hoc, Cliff's δ.

## Reporting
Every R-run is reported, including failed and repeated ones (`autoRepeat` 2, as in the main experiment). Results that contradict a hypothesis above are reported as such, and the manuscript's wording follows them.

## R4 — one peer per member (Fabric), added 2026-12-10 20:30, before any R4 run
Reviewer point 5: with two fixed peers, Fabric's N is the size of the ordering service, not of the membership.
- Fabric Raft and SmartBFT, N = 4 orderers **and** 4 peer organisations with one peer each (Uni1–Uni4), W1; 9 containers × 0.5 core = 4.5 cores. N = 7 and 10 do not fit on the host (Section 7.3).
- Endorsement policy unchanged: channel default `MAJORITY Endorsement`, i.e. 3 of 4 organisations (2 of 2 in the main design).
- Capacity sweep 5→60 tx/s as in Phase 1a (60/90/30 s), three sweeps per arm, median of the three (as D2).
- Code (additive, defaults unchanged): `fabric/scripts/gen-network.js --peer-orgs K` (default 2: byte-identical output checked for bft-4, bft-7, raft-10); `fabric/scripts/bootstrap-channel.sh` loops over all peer organisations instead of the fixed indices 0 1 (with two organisations it issues the identical command sequence, checked with a stubbed peer CLI). Both files are applied only after R2/R3 have finished, so that no run of R2/R3 uses changed code.
- **H5e:** with one peer per member, each Fabric arm keeps at least the capacity of the next lower ladder step relative to its main-experiment value at N = 4, W1 (Raft 40 → ≥ 30 tx/s; SmartBFT 30 → ≥ 20 tx/s), and Raft ≥ SmartBFT still holds. If H5e holds, both stay at or above QBFT's 20 tx/s at N = 4, W1.
