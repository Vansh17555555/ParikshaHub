# Events and queues

## Transport

- **Domain events**: Redis Streams, one stream per producing service (`ev:<service>`), one consumer group per consuming service.
- **Work**: BullMQ queues on the same Redis.
- **History**: every event stays in its producer's `outbox` table. Streams are only the transport.

## Envelope

```json
{ "id": "uuid", "type": "FeePaid", "schemaVersion": 1, "occurredAt": "2026-12-20T01:00:00Z",
  "producer": "payments", "correlationId": "uuid", "causationId": "uuid of the event that caused it",
  "payload": {} }
```

## Delivery rules (all events)

| Rule | How |
|---|---|
| State and event never disagree | Event row written to `outbox` in the same transaction; a relay publishes and marks it. |
| At least once | Ack only after the consumer's transaction commits. A crash before the mark or ack causes a repeat. |
| Duplicates | `processed_events (consumer, event_id)` inserted in the consumer's transaction. |
| Out of order | Each handler is order-independent: upserts that fill separate columns, or "apply only if version is newer". |
| Retry | Unacked messages are reclaimed after 5 s. After 10 deliveries they go to `ev:dead`. |
| Older shape | `UPCASTERS[type][n]` turns version n into n+1 before the handler runs. All events are version 1 today; the path is unit-tested but no event has changed shape yet. |

A consumer must be upgraded before a producer sends a newer version.

## Catalogue

| Event | Producer | Payload | Consumers |
|---|---|---|---|
| ApplicantRegistered | applications | applicantId, name, dob, phone, email, prefs[3], appliedAt, needsGround, needsScribe, waiver, photoKey, photoVersion | payments, allocation, admitcards, results, notifications, gateway |
| PhotoUpdated | applications | applicantId, photoKey, photoVersion | admitcards |
| FeePaid | payments | applicantId, waived | applications, allocation |
| ObjectionFeePaid | payments | objectionId, applicantId | scoring |
| RefundIssued | payments | objectionId, applicantId, amount | none yet |
| SeatAllocated | allocation | applicantId, version, centreId, centreName, shift, seatNo, reason (initial or reallocation) | admitcards, scoring |
| SeatReleased | allocation | applicantId, version | admitcards |
| CentreCancelled | allocation | centreId | none yet (history) |
| AdmitCardIssued | admitcards | applicantId, version, pdfKey, name, centreName, shift, seatNo, reason | results (read model), notifications |
| AdmitCardInvalidated | admitcards | applicantId, version (all versions up to it are invalid) | results |
| SheetIngested | scanning | sheetId (SHA-256 of image), applicantId, answers, imageKey | scoring, results |
| SheetNeedsReview | scanning | sheetId, reason | scoring, results |
| SheetResolved | scanning | sheetId, outcome | scoring, results |
| SheetRejected | scanning | sheetId, reason, hubId | notifications (alert) |
| KeyPublished | scoring | version, kind | results |
| ObjectionFiled | scoring | objectionId, applicantId, amount | payments |
| ObjectionDecided | scoring | objectionId, applicantId, upheld | payments |
| MarksComputed | scoring | normVersion, keyVersion, keyKind, total, chunk, rows[applicantId, sheetId, imageKey, shift, raw, wrong, normalised, provisionalRaw, changes[question, from, to]] | results (staging) |
| ResultPublished / ResultRevised | results | revision, reason, offset, rows[applicantId, normalised, rank, post] (revisions carry only changed rows) | notifications |
| SelectionChanged | results | deptId, revision, reason, selected[], withdrawn[] | notifications (department delivery) |

## Queues

| Queue | Job | Worker | Concurrency / limit | Retries | What re-creates a lost job |
|---|---|---|---|---|---|
| allocation | seat unseated candidates, free cancelled centres | worker-allocation | 1 | 8, exponential from 0.5 s | 5 s sweep for seats at cancelled centres; "Run allocation" again |
| cards-bulk | one admit card | worker-admitcards | 8 | 8 | 500 ms sweep of `issued < wanted` |
| cards-urgent | reissued card (photo, reallocation) | worker-admitcards, own lane | 2 | 8 | same sweep |
| ingest | read one sheet image | worker-scanning | 8 | 8 | 3 s sweep of RECEIVED sheets |
| score | score a batch of sheets (SCORE_BATCH, 10 in compose) under one key | worker-scoring | 4 | 8 | 500 ms sweep of unscored sheets |
| refund | refund one order | worker-payments | 10 | 8, same idempotency key | 1 s sweep of PENDING refunds |
| notify-sms | one SMS | worker-notifications | 20, about 90/s across all copies | 3 | 500 ms sweep of QUEUED rows |
| notify-whatsapp, notify-email | one message | worker-notifications | 20, 500/s | 3 | same |
| notify-dept | one signed department message | worker-notifications | 5 | back-off kept in the database, unlimited, capped at 60 s | 1 s sweep of due messages |
| dead-letter | any job that used all its attempts | none (inspect) | | | |

A killed worker's jobs are picked up after the 10 s lock expires. `GET /admin/queues` shows depths.

## Verifying a department notification

`POST <department endpoint>` with headers `x-timestamp` (system time, ms) and `x-signature`.

```
signature = base64url( HMAC-SHA256( shared_secret, x-timestamp + "." + raw_request_body ) )
```

Compare in constant time, reject timestamps older than your tolerance, and ignore an `id` you have already processed (delivery is at least once). The body is `{id, deptId, revision, reason, selected[], withdrawn[]}`.

A department that was down can also pull: `GET /api/notifications/feed?cursor=<last seq>` with its login.
