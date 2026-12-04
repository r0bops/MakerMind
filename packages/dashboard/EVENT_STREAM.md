# Dashboard event stream contract

The dashboard component listens to server-sent events at `/api/events`. Each `market-event` frame is one JSON object. Replay and live events share this envelope; `source` distinguishes `replay`, `hcs`, or `live` so the interface can label evidence correctly.

```json
{
  "id": "decision-123:proposal:1",
  "at": "2026-12-04T02:00:00.000Z",
  "type": "proposal",
  "actor": "Analyst",
  "decisionId": "decision-123",
  "source": "replay",
  "payload": { "action": "reduce-liquidity", "task": "fund 10 USDC by 12:00 UTC" }
}
```

Required envelope fields are `id`, ISO-8601 `at`, `type`, `actor`, `decisionId`, and object `payload`. Recommended fields are `source`, `txUrl`, `sequence`, and `venue`. The UI treats event payloads as display data only; they never trigger a transaction. Deduplicate by stable `id`; preserve source order by timestamp and sequence where available. Do not convert payment units silently: payment events use decimal `amount` and an explicit `asset`; only HBAR payments count toward an HBAR cap.

## Event types

| Type | Actor | Payload fields |
| --- | --- | --- |
| `agent.started` | specialist name | `task` |
| `proposal` | Analyst | `action`, `task`, optional `terms` |
| `score` | Quant engine | `action`, `score`, optional `unit` |
| `risk.verdict` | Risk Officer | `status` (`APPROVE` or `VETO`), `action`, optional `reason` |
| `payment.settled` | paying agent | `amount`, `asset`, `resource`; `txUrl` points to receipt |
| `position.changed` | executor | `removed`, `venue`, `serial`; `txUrl` points to receipt |
| `venue.transfer` | executor/bridge | `amount`, `asset`, `venue`, `status` (including `IN_TRANSIT`) |
| `hedge.updated` | quant/executor | `beforePct`, `afterPct`, `unit` |
| `execution.receipt` | executor | `status`, `amount`, `asset`; `txUrl` points to receipt |
| `agent.completed` | specialist name | `task` |

`agent.started` illuminates a lane until `agent.completed` or the next terminal event for that actor. A veto event stays visible in the Risk Officer lane and is never rephrased as approval. Data payment details and position/venue movements are rendered from those same events. No event for a bridge or hedge means the dashboard shows no recorded action, not a simulated movement.

The server must replay already-recorded events on connection, then stream new events from the common journal. An event ID or `Last-Event-ID` supports reconnect without duplicate display. If the source is unavailable, the UI marks the stream as reconnecting and keeps verified historical records labeled by source.
