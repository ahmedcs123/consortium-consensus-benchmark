# Consortium Consensus Benchmark

Benchmark of consensus protocols for a university-consortium permissioned ledger:
Hyperledger Besu QBFT vs Hyperledger Fabric 3.x Raft and SmartBFT, across consortium size (N),
emulated inter-institution network conditions, faults and membership changes.
Design: `../03_Experimental_Design.md`. Gap analysis: `../02_Gap_Analysis.md`.

## Status
| Part | State |
|---|---|
| Fabric network generator (Raft / BFT, N orderers, 2 peer orgs, credential-anchoring chaincode) | Self-tested (local processes, no Docker): bft 4/7/10 and raft 4/7/10 all reach `SMOKE OK` |
| Besu network generator for N validators | To do (will generalise `../../05_Research_Exam_TimedRelease/arm-a-ledger/scripts/gen-network.js`) |
| Load generator, fault injection, scheduler | To do (reuse harness from 05) |

## Fabric smoke test (Windows, PowerShell) — no extra downloads except the orderer/peer images
Ready-made networks (compose file + crypto + genesis block) are in `fabric/network/prebuilt/`:
`bft-4, bft-7, bft-10, raft-4, raft-7, raft-10`.
1. Start **Docker Desktop** and wait until it says *Engine running*.
2. Open **PowerShell** and go to one prebuilt network (example: SmartBFT, 4 orderers):
   ```powershell
   cd "$HOME\Downloads\06_Research_Consortium_Consensus\consortium-consensus-benchmark\fabric\network\prebuilt\bft-4"
   ```
3. Build the chaincode image (uses the node:22 image already on the laptop; npm downloads ~5 MB):
   ```powershell
   docker compose build anchorcc
   ```
4. Start orderers, peers and the chaincode container (first time pulls fabric-orderer and fabric-peer 3.1.4):
   ```powershell
   docker compose up -d
   ```
5. Join the orderers to the channel (expect `ORDERERS JOINED`):
   ```powershell
   docker compose run --rm joiner node /scripts/osn-join.js
   ```
6. Join the peers, deploy the chaincode and run the smoke test (expect `SMOKE OK`):
   ```powershell
   docker compose run --rm tools /scripts/bootstrap-channel.sh
   ```
7. Resource snapshot:
   ```powershell
   docker stats --no-stream
   ```
8. Stop and remove everything (the prebuilt folder can be reused; delete `shared\ccid` before the next start):
   ```powershell
   docker compose down -v
   Remove-Item .\shared\ccid -ErrorAction SilentlyContinue
   ```
For another configuration use another folder under `prebuilt\`. New configurations (other N, CPU or
batch settings) are made with `gen-network.js` + `bootstrap-crypto.sh` (needs cryptogen/configtxgen).

## Layout
```
fabric/
  scripts/gen-network.js        writes crypto-config.yaml, configtx.yaml, docker-compose.yml, network.json
  scripts/bootstrap-crypto.sh   cryptogen + configtxgen (optional, where the Fabric binaries exist)
  scripts/prebuild-all.sh       builds network/prebuilt/{bft,raft}-{4,7,10}
  scripts/osn-join.js           joins orderers via the channel participation API (plain Node, mTLS)
  scripts/bootstrap-channel.sh  peer joins, chaincode lifecycle, smoke test (peer CLI only, no jq)
  network/prebuilt/             ready-made networks for the pilot
  tools/                        UNUSED (first approach; replaced because of the slow download)
  chaincode/anchor/             credential-anchoring chaincode, chaincode-as-a-service
harness/_reused_from_05/        copies (not moves) of the validated harness from the exam study
docs/RUN_LOG.md                 every smoke / pilot / measured run
```

## Archive and data availability

- Code, plans, pre-registration and analysis (this repository, release v1.0): https://doi.org/10.5281/zenodo.25007138
- Per-run summaries of all 940 runs and every derived table: `results/analysis/2026-12-09/`
- Raw per-transaction logs and resource samples (`results/raw`, ~290 MB) are not included; they are available from the corresponding author on reasonable request (see `docs/DEVIATIONS.md`, D4).
