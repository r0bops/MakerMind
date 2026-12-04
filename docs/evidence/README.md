# Desk evidence

These screenshots were captured from a production Next.js build with the dashboard connected to public testnet reads and a local, disposable PostgreSQL ledger seeded for the budget panel. They are not public transaction receipts.

| File | Surface | Evidence class |
| --- | --- | --- |
| `verified-position.png` | `/desk?mode=verified`, position tab | live Robinhood Chain testnet read, wallet disconnected |
| `verified-activity.png` | `/desk?mode=verified`, activity tab | live Hedera Mirror Node stream where available; local worker/budget fixtures where noted |
| `verified-exposure.png` | `/desk?mode=verified`, exposure tab | local PostgreSQL integration fixture (reserved/released/settled states) |
| `verified-shift.png` | `/desk?mode=verified`, venue-shift tab | no reconciled public shift; declined recentre is a recorded planner fixture |
| `verified-vault.png` | `/desk?mode=verified`, owner/vault tab | live Hedera testnet vault readback; mandate not readable on the selected deployment |
| `verified-decision.png` | `/desk?mode=verified`, decision tab | API fork rehearsal; owner rejection recorded, no public submission |
| `onboarding-review.png` | `/onboard`, review step | browser draft; no vault configured in this build |

The public NFT 1103185 position uses the mint transaction and HCS sequence 11 recorded in [DESK_POSITION_REPORT.md](../DESK_POSITION_REPORT.md). A new public owner-authorized reduction and a coordinated venue shift remain blocked on the owner/executor and venue-operator signers described in [DESK_BACKEND_INTEGRATION.md](../DESK_BACKEND_INTEGRATION.md).
