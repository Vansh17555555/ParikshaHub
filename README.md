# ParikshaHub

Exam platform for the fictional Saptagiri State Recruitment Board: application, fee, centre allocation, admit cards, sheet upload, scoring, objections, results and notifications.

- **Live URL:** https://34-93-106-140.sslip.io (demo logins below; a small server, so the first pages can be slow)
- **Walkthrough video:** https://www.loom.com/share/820f1d60edd74444a215abefe72d9e81

## Run it

Only a container runtime with Compose is needed.

```sh
docker compose up --build -d
```

Open http://localhost:8080. A `seed` container loads 300 candidates and takes them through to a published result (about a minute; follow with `docker compose logs -f seed`). `DEMO_APPLICANTS=1000` or `SCALE=0.01` changes the size. Allow about 8 GB of memory for containers.

Stop and delete all data: `docker compose down -v`.

## Demo logins

Password for all: `demo1234` (change with `DEMO_PASSWORD`; `ADMIN_PASSWORD` sets the admin's).

| Role | Username |
|---|---|
| Applicant | `APP0000001` … `APP0000300` |
| Exam controller | `controller` |
| Centre staff | `centre` |
| Scanning hub | `hub1`, `hub2` |
| Examiner | `examiner` |
| Recruiting department | `D01` … `D40` |
| Admin | `admin` |

## Tests, scenarios, load test

**These erase the demo data** (`docker compose down -v && docker compose up -d` brings it back).

```sh
docker compose run --rm tools test                      # unit, property and all scenario tests
docker compose run --rm tools scenario all              # every scenario, then the invariant report
docker compose run --rm tools scenario 11 --seed 42     # one scenario
docker compose run --rm tools scenario 4 --size 500     # with more applicants (default 200)
docker compose run --rm tools loadtest --size 1000
docker compose run --rm tools journey APP0000001        # one candidate's events (does not erase data)
```

The seed fixes the generated data and injected choices; timing and random ids still differ between runs.

## Scale and break it

```sh
docker compose up -d --scale worker-admitcards=3 --scale worker-scoring=3
docker compose kill worker-scoring      # or any one service
docker compose start worker-scoring
```

Queue depths: log in as `admin` → Queues. Every response carries `x-correlation-id`; "Trace this id" shows the events published and consumed for it.

## Scenario status

| # | Scenario | Status | Notes |
|---|---|---|---|
| 1 | Gateway timeout, repeated and late callback | Pass | |
| 2 | Allocation | Pass, at 200 | Not run at 9 lakh |
| 3 | Centre cancels | Pass, small | The cancelled centre holds under 10 candidates at the default size |
| 4 | Card worker killed | Pass | |
| 5 | Photo update jumps the queue | Pass | |
| 6 | Status checks during generation | Pass, small | 1,000 status calls; not "thousands of downloads" |
| 7 | Broken and repeated upload | Pass | |
| 8 | Unreadable sheets | Pass, small | 10 sheets, not 3,000 |
| 9 | Objections and refunds | Pass, small | 400 objections, not 12,000 |
| 10 | Revised key | Pass | |
| 11 | Scoring worker killed | Pass | |
| 12 | Publication minute, scoring down | Pass | |
| 13 | SMS rate limit and silent drops | Pass, small | 200 SMS, not 9 lakh |
| 14 | Correction, department down | **Partial** | The correction is triggered by a key change, not a normalisation fault; "a day" is a short outage |
| 15 | Late attendance | **Not built** | |
| 16 | Corrupt image | Pass | |
| 17 | Event shape change | **Not demonstrated** | Upcaster hook exists and is unit-tested; all events are version 1 |
| 18 | Rebuild merit list | **Not built** | |

## Public deployment

On a 2 GB server set `POLL_SCALE=5` in `.env`; it works but is slow. 4 GB or more is better.

**Free, always on (for example an Oracle Cloud "Always Free" VM, or any VPS with 8 GB):**

1. Create the VM, install Docker, open ports 80 and 443.
2. Clone this repository there.
3. `cp .env.example .env` and change every value. `<ip-with-dashes>.sslip.io` is a free hostname for your IP.
4. `docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`
5. Run the test tools on the server only, never exposed: `docker compose run --rm tools scenario 1`.

**Free, temporary, from your own machine:** `docker compose -f docker-compose.yml -f docker-compose.tunnel.yml up -d`, then read the URL from `... logs tunnel`. It works only while the machine is on. Anyone with the URL can use the demo logins, so set `ADMIN_PASSWORD` first.

## Documents

- [Solution](docs/solution.md): requirements, decisions, architecture, limitations
- [API](docs/openapi.yaml)
- [Events and queues](docs/events.md)
- [Operations](docs/operations.md): capacity, failure, cost, measured load

## Layout

`src/domain` pure rules · `src/shared` outbox, inbox, queues, clock, auth · `src/services/*` one folder per service · `src/sim` simulators · `src/runner` scenarios, invariants, load test · `web` React UI · `migrations` one set per service
