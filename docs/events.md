# Events and queues

Queue names include the payload version. Producers place payloads in their own PostgreSQL outbox in the same transaction as the state change. Each relay reads unsent rows using `FOR UPDATE SKIP LOCKED`, submits to BullMQ with the outbox UUID as the job ID, and timestamps the row after Redis acknowledges. Redis is persistent in local Compose.

| Queue | Producer | Consumer | Version 1 payload | Consumer idempotency |
| --- | --- | --- | --- | --- |
| `candidate-eligible-v1` | Applications API | Eligibility worker | `{id, needs, preferences, submittedAt}` | One row per candidate UUID. The footprint is immutable. |
| `allocation-requested-v1` | Allocation API | Allocation worker | `{runId}` | Lock the draft row. A stored digest means all assignments have committed. |

`id` and `runId` are UUIDs. `needs` is a bitmask with bit 1 for ground floor and bit 2 for a scribe. `preferences` is an ordered array of three distinct district IDs. `submittedAt` is a UTC ISO timestamp with microseconds preserved. Job execution retries up to ten attempts with exponential backoff starting at 500 ms. Exhausted jobs stay in the failed set for inspection. A queue replay always uses the same outbox ID.

The simulated gateway signs `applicantId.reference.status.amountPaise` as a lowercase SHA-256 HMAC in `X-Gateway-Signature`. Only the Applications API accepts this callback. Department notification endpoints and their signing protocol are pending.
