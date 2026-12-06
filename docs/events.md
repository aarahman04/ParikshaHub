# Events and queues

Each topic below is a BullMQ queue. The outbox record carries an ID, topic, body, creation date and relay timestamp. The relay sends with the outbox UUID as the job ID, then records relay success in the same producer transaction that selected the row. An acknowledgement lost between Redis and PostgreSQL leads to the same queue ID on retry. Retained failed jobs serve as the dead-letter list, with operator inspection required before replay. Retries use exponential delay starting at 500 ms, with up to 10 attempts. Department delivery uses fixed retries up to 1,200 attempts, every second in the demo or every two minutes without the demo flag.

Bodies use JSON. UUID fields use the standard textual form. Exam fields use a lowercase cycle slug. Times use UTC ISO 8601. Unlisted fields are ignored by most downstream parsers, so producers can add optional fields within v1. Breaking changes require a new topic and explicit dual production or a version adapter before either side is replaced.

| Queue | Producer → consumer | v1 body | Idempotency boundary |
| --- | --- | --- | --- |
| `candidate-eligible-v1` | Applications → Eligibility worker | `{id, preferences[3], needs, submittedAt, exam?, profile?, trace?}`. Profile has name and birth date. | Candidate primary key |
| `intake-closed-v1` | Applications → Eligibility worker | `{exam, expected, trace}` | Cycle primary key |
| `allocation-requested-v1` | Allocation API → Allocation worker | `{runId, trace?}` | Run lock and digest |
| `card-requested-v1` | Allocation API → Card worker | `{token, trace, priority, crashOnce?}`. Photo jobs use priority 1 and bulk uses 10. | Token plus immutable object path |
| `roster-frozen-v1` | Allocation API → Scoring roster consumer | `{exam, trace, seats:[{candidate,shift,birthDate}]}` | Cycle roster and candidate keys |
| `roster-amended-v1` | Allocation API → Scoring roster consumer | `{exam, trace, seats:[{candidate,shift}]}`. Sent when a cancelled centre's candidates are reseated before any sheet arrives. | Overwrites the seat's shift; replay sets the same value |
| `sheet-uploaded-v1` | Scoring API → Scan worker | `{exam, candidate, sha, trace}` | Fingerprint per upload and canonical sheet per seat |
| `score-requested-v1` | Scoring API → Score worker | `{exam, version, candidate, trace}` | Mark primary key by version and candidate |
| `objection-refund-v1` | Scoring API → Refund worker | `{id, trace}` | Objection payment ID and immutable refund timestamp |
| `snapshot-ready-v1` | Score worker → Snapshot worker | `{exam, version, kind, reason, stats, entries, trace}`. Entries contain candidate, shift, sheet hash, raw and normalised marks, rank and question changes. | One immutable snapshot per exam and version |
| `notification-requested-v1` | Results scheduler → Notification worker | `{exam, version, candidate, trace}` | Vendor key per candidate, revision, channel; database receipt state |
| `department-selection-v1` | Results scheduler → Department webhook worker | `{type, schemaVersion, exam, revision, releasedAt, reason, trace, selected:[{candidate,rank}]}` | Receiver inbox per revision |

The notification worker applies a broker-wide cap of 100 jobs per second. It writes a vendor request using a stable key, waits for the simulator’s receipt window and tries WhatsApp if SMS remains unconfirmed. BullMQ stalled-job handling allows work to resume after a killed process. A job’s state transition can be replayed without a second logical payment, card, mark, or vendor delivery.

## Verify signed department events

The sender posts to `/department/events` and supplies `X-Pariksha-Signature` with the lower-case hexadecimal HMAC-SHA-256. Use the shared department key and compare the digest in constant time. For v1 the bytes are UTF-8 compact JSON in the exact field order listed below. Each selected item is emitted as `{candidate,rank}` and the entries are sorted by ascending rank.

```json
{"type":"SelectionPublished","schemaVersion":1,"exam":"demo","revision":2,"releasedAt":"2026-12-05T12:00:00.000Z","reason":"Reviewed answer key","trace":"example-trace","selected":[]}
```

Persist the complete event and its exam/revision before returning a 2xx. Keep all delivered revisions and take the greatest revision as current, even if an older event arrives late. Review the complete selected set per revision to identify additions and withdrawals. The fixture does this for one simulated department. The shared key is a local demo credential. A deployable receiver would use a unique secret per department and a replay policy.
