# Operations

## 1. Deployed setup

https://34-93-106-140.sslip.io

| Item | Value |
|---|---|
| Server | one Google Compute Engine `e2-small` (2 shared vCPU, 2 GB, 4 GB swap), Mumbai, 30 GB disk |
| Network | its own VPC; only ports 80, 443 and 22 are open; no cloud service account |
| HTTPS | Caddy with a Let's Encrypt certificate, hostname from sslip.io |
| Software | the same Compose file, plus `docker-compose.prod.yml` and `POLL_SCALE=5` |
| Secrets | generated on the server, in `/opt/parikshahub/.env`, not in the repository |

**This server is too small for the system, and it shows.** All 23 processes fit in memory (about 1.6 GB plus some swap), but a shared-core CPU cannot keep up while they start: load passed 60 on 2 CPUs, the demo data load timed out and resumed several times, and sheet upload ran below 1 per second (18 per second on the laptop). Use 4 GB and dedicated cores for anything beyond a demonstration. The load test numbers below are from a laptop, **not** from this server.

## 2. Measured numbers

One laptop (12 logical CPUs, 8 GB given to containers), one copy of every service and worker, load generator on the same machine. 2,000 published results, 500 distinct users, 10 s per step. Command: `docker compose run --rm tools loadtest --size 2000`.

### Result lookups

| Path | Connections | Requests/s | p50 | p97.5 | p99 | Errors |
|---|---|---|---|---|---|---|
| gateway | 10 | 1,334 | 6 ms | 19 ms | 23 ms | 0 |
| gateway | 50 | 2,965 | 14 ms | 38 ms | 50 ms | 0 |
| gateway | 100 | 3,241 | 27 ms | 72 ms | 93 ms | 0 |
| gateway | 200 | **4,040** | 46 ms | 84 ms | 105 ms | 0 |
| gateway | 500 | 3,647 | 126 ms | 195 ms | 1,546 ms | 0 |
| gateway | 1,000 | 2,487 | 330 ms | 2,423 ms | 4,630 ms | 0 |
| results service direct | 200 | 8,898 | 20 ms | 35 ms | 43 ms | 0 |
| gateway, scoring stopped | 100 | 3,019 | 29 ms | 65 ms | 73 ms | 0 |

**It starts to struggle between 200 and 500 connections**: throughput stops rising and p99 goes past 1 s. The results service alone does more than twice the gateway's rate, so the gateway's proxying is the limit. These are first-revision lookups; a corrected result adds a history query.

### Stages for 2,000 candidates

| Stage | Time | Rate |
|---|---|---|
| Register | 7.2 s | 280/s |
| Pay fees (simulated gateway) | 22.7 s | 80/s |
| Allocate | 1.1 s | |
| Generate admit cards | 50.5 s | 40/s |
| Upload and ingest sheets (one hub, one at a time) | 109.2 s | 18/s |
| Score, then re-score | 2.6 s, 2.8 s | about 700/s |
| Normalise, publish | 0.4 s, 0.5 s | |

## 3. Admit card release (9 lakh)

The next figures are **arithmetic from the rates above, not measurements**.

- Generation at 40/s is about **6 hours** for one worker. Start it at least a day before release. Extra workers (`--scale worker-admitcards=4`) share the queue safely; how close to 4x they get has not been measured.
- Downloads: 9 lakh in 48 hours is about 5/s on average. A 10x spike is 50/s. PDF downloads were not load tested.
- Back-pressure: only about 2,000 jobs are queued at a time; the database holds the rest.
- Reissues use their own queue, so a bulk backlog does not delay them.
- A killed worker loses nothing: its jobs return after 10 s, and the sweep re-queues anything missing.

## 4. Result day

- **Lookups:** 20 lakh in an hour is 560/s on average. A 5x peak of 2,800/s is within the 4,000/s measured, with little margin. Run 2 or 3 gateway and results instances behind the load balancer (untested).
- **Publication:** results are computed and loaded beforehand. Visibility is a time comparison on each read, so nothing has to run at the minute.
- **Scoring down:** lookups do not call it (measured above).
- **Notifications:** at about 90 SMS/s only 1.6 lakh leave in 30 minutes, so `RESULT_SMS_LIMIT` should be 160000 and the other 7.4 lakh go by WhatsApp at about 410/s. The WhatsApp limiter is 500/s. **Not tested at volume.**
- **Departments:** 40 signed messages, retried with back-off until delivered, plus the pull feed.

## 5. What breaks first at full scale

1. **Redis memory.** Event streams are never trimmed and Redis does not evict, so writes fail when it fills. Needs a trimming job that respects consumer positions.
2. **Allocation, normalisation and publication** each load all rows into memory in one transaction. They need streaming or batching.
3. **The gateway**, for lookups.
4. **Single Postgres, Redis and object store.** Production needs replicas and tested backups.

## 6. How queues drain

Each queue is fed from the database a window at a time, so depth stays bounded and a slow vendor makes rows wait instead of jobs pile up. Retries back off exponentially; jobs that use every attempt go to `dead-letter`, events to `ev:dead`. `GET /admin/queues` shows both.

## 7. Keeping money and marks correct

| Risk | Protection |
|---|---|
| Double charge | one pending order; unique ledger row; status query decides; a second success is refunded |
| Double refund | one refund row per order; same idempotency key on every call |
| Wrong key version | one key version covers all shifts; publish refuses a run older than the newest key |
| Partial publication | refused while any sheet is unscored or in review |
| Silent change | revisions are only appended |

Daily check in production (not built): compare the ledger with the gateway's settlement file.

## 8. Monitoring and alerts

**Exists:** health checks on every process, JSON logs with a correlation ID, queue depths, trace by ID, alerts for rejected sheets.

**Should be added before real use:**

| Alert | Threshold |
|---|---|
| Any message in `dead-letter` or `ev:dead` | above 0 |
| Unpublished outbox rows | older than 30 s |
| Orders pending | older than 15 min |
| Redis memory | above 70% |
| Lookup p99 | above 500 ms |
| Notifications not delivered | rising after the fallback window |

## 9. Rough monthly cost

Assumed list prices for planning, not quotes.

| Setup | Cost |
|---|---|
| Demo: one free-tier VM | 0 |
| Demo: the current `e2-small` with disk and address | about US$20 |
| Demo: a comfortable 4 vCPU, 8 GB VM | about US$50 to 100 |
| Production: 3 app VMs, managed Postgres and Redis with replicas, object storage, load balancer | about US$500 to 900 |
| Per exam: 9 lakh result messages (SMS about ₹0.2, WhatsApp about ₹0.8) | about ₹6 to 7 lakh |
