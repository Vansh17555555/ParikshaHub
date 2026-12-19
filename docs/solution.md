# Solution document

## 1. Derived requirements

1. Money: one exam-fee charge per applicant, one refund per upheld objection, under gateway timeouts, repeated and late callbacks, and disagreeing status.
2. Seats: hard capacity per centre and shift; scribes are limited like seats; same input gives the same output; a cancellation moves only the displaced.
3. Admit cards: versioned; exactly one valid version at a time; old versions fail the QR check; urgent reissues overtake bulk work.
4. Sheets: resumable upload; the same image counts once; a second *different* image for the same candidate needs a person; unreadable and damaged are different cases.
5. Marks: traceable to image, key version and normalisation version; keys are data; one key version covers all three shifts.
6. Publication: complete or not at all; visible to everyone from one instant; append-only revisions with reasons.
7. Lookups and checks: served from a read model that does not call the services behind it.
8. Notifications: at most once per channel, at least one channel; departments can be down for a day.
9. Privacy: a candidate reads only their own data.
10. Operability: any single process can be killed; workers can be copied; one ID traces a request.

## 2. Conflicts and open questions

| Conflict or gap | Decision |
|---|---|
| 9 lakh notifications in 30 minutes needs 500/s; SMS takes 100/s | SMS for the first 1.8 lakh (`RESULT_SMS_LIMIT`), WhatsApp for the rest. All-SMS takes 2.5 hours. |
| SMS drops silently: how would we know? | Assume a queryable delivery report. No report within 60 s (system time) means unreached, and we go to WhatsApp, then email. **Ask the vendor.** |
| "Never the same SMS twice" vs "find the unreached" | The row is claimed before the vendor call. An unknown outcome is never resent on that channel. |
| District preference then application time vs accessibility | Accessibility candidates are placed first, same ordering among themselves. |
| Does preference rank or application time dominate? | Preference round first: all first choices by time, then second, then third. |
| 3 shifts over 2 days | Read as 3 shifts in total; the allocator rotates over a district's centre-shifts to keep shifts balanced. |
| Not enough seats | Explicit `unallocated` list with a reason. Never overfill, never seat outside preferences. |
| Gateway callback and status query disagree | Only the status query changes money state. The callback only triggers it. |
| Gateway times out: retry? | No. The order stays pending and is polled; a second order is refused while one is pending. |
| Fee waiver | A zero-amount ledger charge, so "has paid" has one meaning. |
| Unreadable sheets: does scoring wait? | Raw scoring does not wait. **Normalisation and publication do**, for every shift, because the overall mean and SD use every sheet. |
| Two bubbles marked | Wrong (-0.25). A multi-answer question accepts any one listed option. |
| Normalisation details | Population SD; rounded once to 2 decimals, half away from zero; a shift with SD 0 gets the overall mean; absent candidates are not in the statistics. |
| Ties after wrong answers and date of birth | Roll number, so ranks are total and repeatable. |
| Who is selected for which post? | The brief gives no rule. Departments are filled in ID order by merit rank. A real system needs candidate post preferences and reservation rules. |
| When are objections upheld? | When the final key differs from the provisional key for that question and shift. |
| "QR anyone can check" vs privacy | Signed token; the answer shows validity, roll number, initials, centre and shift. No photo. |
| "Never wrong" vs corrections | Nothing published is updated; a correction is a new numbered revision that shows earlier values. |
| Hard-to-guess lookups vs result-day convenience | Lookups need a login token. Roll number plus date of birth would be guessable. |

## 3. Architecture

```mermaid
flowchart LR
  U[Browser / hubs / departments] --> G[gateway + React]
  G --> A[applications] & P[payments] & AL[allocation] & AC[admitcards] & SC[scanning] & SR[scoring] & R[results] & N[notifications]
  subgraph Redis
    S[(Streams: events)]
    Q[(BullMQ: work)]
  end
  A & P & AL & AC & SC & SR & R & N -->|outbox relay| S -->|consumer groups| A & P & AL & AC & SC & SR & R & N
  AL & AC & SC & SR & P & N --> Q --> W[one worker process per service]
  AC & SC & R --> O[(SeaweedFS, S3 API)]
  P --> GW[sim: payment gateway]
  N --> V[sim: SMS, WhatsApp/email, departments]
  H[sim: scanning hub] --> SC
```

Each service has its own database **and database login** in one Postgres server; `CONNECT` is revoked for everyone else.

### Boundaries

| Service | Owns | Why separate |
|---|---|---|
| applications | people, photos | personal data in one place |
| payments | ledger, orders, refunds | money rules and audit; the gateway's failures stay here |
| allocation | seats | one writer under one lock; batch-shaped load |
| admitcards | card versions | CPU-heavy, scales on its own |
| scanning | uploads, sheets, review | heavy ingest from poor networks |
| scoring | keys, marks, objections | recalculation must not affect lookups |
| results | publications and **read models** | must stay up on result day with others down |
| notifications | messages, department delivery | slow, unreliable vendors |
| gateway | logins, routing, UI | the only public port |

## 4. Decision records

**ADR 1: Redis Streams for events, BullMQ for work.** Redis is already required. Streams give consumer groups and replay; BullMQ gives retries with back-off, priorities through separate queues, a shared rate limiter and stalled-job recovery. RabbitMQ or Kafka would add a component to run and explain; Kafka's partitioned log is more than 9 lakh events need. Postgres-only queues would put queue load on the system of record. *Cost:* Redis is one point of failure. AOF is on, pending work is always re-derivable from the database, and the outbox holds history; an automated replay command is **not** written yet.

**ADR 2: Transactional outbox plus inbox.** State and event commit together; consumers record event IDs in the same transaction as their effect.

**ADR 3: Allocation is a pure function.** `src/domain/allocate.ts` takes candidates and centres and returns seats. Total ordering on (accessibility, preference round, time, ID) makes it repeatable and property-testable. The run only seats candidates who have none, so a cancellation cannot move anyone else.

**ADR 4: The database enforces capacity.** A trigger maintains counters and `CHECK` constraints reject overfill; unique `(centre, shift, seat)` and primary key `applicant_id` give one seat each.

**ADR 5: Normalisation is a batch step in scoring.** It needs every raw score, so it cannot be incremental. It refuses to run while any sheet is unscored or in review, and each run is a new version.

**ADR 6: Publication is a time-gated pointer.** Results are written ahead into `result_rows` and Redis. A revision is visible when system time ≥ `publish_at`, checked on every read, so there is no switching job that could be late or half done. If Redis is down, Postgres answers.

**ADR 7: SeaweedFS for objects.** The brief allows any local S3-compatible store. MinIO no longer publishes images; SeaweedFS is free (Apache 2.0) and the code uses only the S3 API.

**ADR 8: One image, many processes.** `SERVICE` selects what a container runs. One build, identical dependencies.

### Added components and why

| Addition | Why |
|---|---|
| `pdf-lib`, `qrcode` | admit card PDF and QR |
| `fast-check`, `vitest`, `autocannon` | property tests, tests, load test |
| Docker socket in the `tools` container only | the scenario runner kills and restarts workers |

## 5. Scenario status

See the table in the [README](../README.md#scenario-status).

## 6. Known bugs and limitations

- Answer sheets are **synthetic** grids that this project draws and reads. There is no deskewing or real optical mark recognition.
- Nothing has been run at 9 lakh. Allocation, normalisation and publication load all rows into memory in one transaction, which needs batching or streaming at full scale.
- Audit endpoints used by the tests return whole tables. They are internal, and would not survive full scale.
- One Postgres, one Redis, one object store: each is a single point of failure.
- The gateway buffers proxied bodies and is the first thing to saturate on lookups.
- Events are all version 1; scenario 17 is not demonstrated.
- Attendance (scenario 15) is not built. A merit-list rebuild command (18) is not built.
- Department delivery stops nothing if a secret leaks: there is no rotation.
- Demo logins share one password; there is no rate limiting or account lockout on login.
- The publication check relies on events the results service has received; a sheet ingested in the last instant before publishing could be missed. Scoring refuses to normalise with unscored sheets, which narrows but does not close this window.
- Changing a photo after publication or cancelling a centre after the exam is not blocked.
- Simulators keep state in memory, so killing one loses its records.

## 7. Use of AI

The code, tests and documents were written with Claude Code (an AI coding assistant), working from a prompt I wrote that fixed the stack, the service list and the starting decisions. Checks applied to the output:

- the scenario runner against the running containers, which checks the ten invariants after each scenario;
- unit tests, and property tests with random sequences for invariants 2, 3 and 4;
- type checking in the image build.

Not yet done: a line-by-line human review.
