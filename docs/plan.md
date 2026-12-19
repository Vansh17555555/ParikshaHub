# ParikshaHub build plan (for review, no code yet)

## 1. Where I change your proposal, and why

| # | Finding | Decision |
|---|---|---|
| 1 | 9 lakh notifications in 30 min needs 500/s. SMS allows 100/s, so only 1.8 lakh fit; 9 lakh SMS takes 2.5 h. | Split channels on result day: SMS up to its limit, WhatsApp (costlier) for the overflow, email as last fallback. Scenario 13 (all SMS) still runs as written, and the docs state it cannot meet 30 min. |
| 2 | A silently dropped SMS is only detectable if the vendor gives some delivery report. The brief does not say it does. | Assume SMS has a queryable delivery report; "no report within N min" means not reached, and we go to *another* channel, never resend on SMS. Listed as an open question. |
| 3 | A unique ledger row does not stop the gateway charging twice. | Refuse a new order while one is pending. Only the status query changes money state (callbacks trigger it). If two orders both succeed, auto-refund the extra one. |
| 4 | A unique refund row does not make a refund exactly-once if the refund call times out. | Refund call carries an idempotency key; unknown outcome is resolved by querying, not retrying blind. |
| 5 | The overall mean and SD depend on every sheet, so one unresolved sheet affects every shift. | Raw scoring continues; **all** normalisation and publication wait until every sheet is scored or has an explicit human disposition. |
| 6 | One score row per (sheet, key, normalisation) duplicates raw marks. | `raw_score` unique (sheet, key version); `normalised_mark` unique (sheet, normalisation version). |
| 7 | Content-hash dedupe misses a re-scan of the same sheet. | Also unique on (candidate, paper); a second different image goes to review. |
| 8 | A reviewer has only a container runtime, so `npm run` and `make` are not enough (and `make` is not installed here). | `docker compose up`; `docker compose run --rm tools test \| scenario <n> --seed 42 \| loadtest`. |
| 9 | Redis is a single point for streams and queues. | AOF on; the database is the record of pending work; a sweeper re-enqueues and the outbox can replay after Redis loss. |

## 2. Other conflicts, with proposed answers

- "District preference then application time" vs accessibility: allocate accessibility candidates first (same ordering among themselves), then everyone else.
- "3 shifts over 2 days": read as 3 shifts in total. A candidate gets one; the allocator fills shifts in a fixed order.
- Capacity: 450 centres x about 700 seats x 3 shifts is about 9.45 lakh for 9 lakh applicants, so it is tight. Overflow: preference 1, 2, 3, then an explicit `unallocated` list. Never overfill.
- Scribes: each centre has a scribe count per shift, enforced like seats.
- "QR anyone can check" vs privacy: signed token; shows valid/invalid, masked name, centre, shift. No photo.
- "Published result never wrong" vs corrections: append-only revisions with number and reason.
- "Exact minute for everyone": the read path compares the injected clock with the publish pointer on each request; no client or CDN caching.

## 3. Services (one TypeScript image, one entrypoint each)

| Service | Workers | Tables (own database and DB user) |
|---|---|---|
| applications | - | applicants, photos, fee_waivers |
| payments | reconcile, refund | orders, ledger_entries (unique applicant+purpose), refunds, gateway_log |
| allocation | allocate, reallocate | applicant_view, centres, centre_shifts (CHECK allocated <= capacity), allocation_runs, allocations (unique run+applicant) |
| admit-cards | pdf (bulk + urgent queues) | card_inputs, admit_cards (unique applicant+version), card_runs |
| scanning | ingest | upload_sessions, chunks, sheets (unique hash), review_items |
| scoring | score, normalise | answer_keys, raw_scores, norm_runs, normalised_marks, objections, rescore_runs |
| results | publish | staged_results, publications, result_revisions, merit_entries, lookup_view |
| notifications | sms, whatsapp, email, dept, reconcile | contacts, notifications (unique candidate+revision+channel), receipts, departments, dept_deliveries, dept_feed |
| api (gateway + web) | - | users, sessions |
| simulators | - | payment, sms, whatsapp, hub, department (one image, five containers) |

Every service database also has `outbox` and `processed_events`.

## 4. Event catalogue draft

| Event | Producer | Consumers |
|---|---|---|
| ApplicantRegistered | applications | payments, allocation, admit-cards, notifications |
| PhotoUpdated | applications | admit-cards |
| FeePaid | payments | applications, allocation |
| RefundIssued | payments | scoring, notifications |
| SeatAllocated / SeatReleased | allocation | admit-cards, scanning |
| CentreCancelled | allocation | admit-cards, notifications |
| AdmitCardIssued / AdmitCardInvalidated | admit-cards | notifications, api read model |
| SheetIngested | scanning | scoring |
| SheetNeedsReview / SheetRejected | scanning | scoring, notifications |
| ObjectionFiled | scoring | payments |
| ObjectionFeePaid | payments | scoring |
| ObjectionDecided | scoring | payments, notifications |
| KeyPublished | scoring | scoring |
| SheetScored, NormalisationComputed | scoring | results |
| ResultPublished / ResultRevised | results | notifications |

Envelope: `{id, type, schemaVersion, occurredAt, producer, correlationId, causationId, payload}`.

## 5. Build order and my time estimates (rough; container builds and debugging dominate)

| Slice | Content | Estimate |
|---|---|---|
| 1 Foundation | monorepo, shared package, compose, migrations, health checks, runner skeleton | 30-45 min |
| 2 Minimum | scenarios 1, 2, 4, 7, 10 with tests and a plain UI | 2-3 h |
| 3 Strong | 3, 5, 9, 11, 16, 13, 12, property tests, read-model proof, load test | 2-3 h |
| 4 Deployment config and docs | compose for a VPS, five documents, README | 1 h |
| 5 Stretch | 6, 8, 14, 15, 17, 18, only if wanted | 1-2 h |

A commit follows each green slice. `docs/brief.pdf` is git-ignored: it is Algohire's document and contains personal email addresses.

## 6. This machine

15.7 GB RAM with about 3.5 GB free, 12 logical CPUs, 353 GB disk. Docker Desktop is installed but stopped. Close heavy apps before the build. Load-test numbers from this laptop will be labelled as such.
