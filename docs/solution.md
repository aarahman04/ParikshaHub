# ParikshaHub design

## First milestone

Payment creates a stable, auditable eligibility event. Allocation is the first downstream check that the service boundaries, event delivery and data constraints work together. It also removes a dependency for the next minimum-tier scenario, generating admit cards after worker loss.

```mermaid
flowchart LR
  G[Gateway simulator] <-->|Initiate, query, signed callback| A[Applications API]
  G --- GDB[(Gateway database)]
  A --- ADB[(Applications database and outbox)]
  ADB --> AR[Applications relay]
  AR --> R[(Redis and BullMQ)]
  R --> EW[Eligibility worker]
  EW --> SDB[(Allocation database and outbox)]
  S[Allocation API] --- SDB
  SDB --> SR[Allocation relay]
  SR --> R
  R --> SW[Allocation worker]
  SW --> SDB
```

The three database roles share a local PostgreSQL instance. Each has access only to its own database. Separate worker processes consume eligibility events and allocation requests. BullMQ provides retry delays and stalled-job recovery on the required Redis dependency. PostgreSQL remains the authority for fee state and seat assignments.

## Requirements and decisions

| Situation | Decision |
| --- | --- |
| A gateway times out after capturing ₹500, then retries the callback | Use one capture per application ID in the simulator. The application row stores a unique provider reference, and eligibility is appended in the same transaction. Only authenticated evidence of a captured ₹500 advances payment. A timeout or a missing query response leaves it unresolved. A confirmed application never regresses. |
| Finance and the applicant disagree about a waiver | Treat the waiver as an immutable operator-provided decision for this slice. A waived application becomes eligible at creation and cannot initiate a capture through the Applications API. |
| District preference, application time and accessibility compete | Run one round per preference rank. Within each rank use UTC submission time and then candidate ID. Every physical seat belongs to exactly one capability pool. Within a district, reassign occupants to compatible pools to fit an additional applicant without taking anyone's district away. |
| All three choices are full or incompatible | Use remaining compatible inventory in district ID order. A genuine shortage stays visible as a waiting count. This policy can also leave a waitlist when another district configuration would seat everyone by displacing a candidate from their preferred district. The board needs to decide if avoiding that waitlist outranks retaining the district already earned. |
| An allocation job retries or receives incomplete eligibility | A run ID binds an immutable inventory request and expected roster count. A mismatch retries with backoff. Successful assignments and their summary commit together. The stored digest is computed from candidate, pool and ordinal. Multiple runs are drafts. Only a future activation step will select a current run. |
| A relay crashes after sending an event | Outbox writes commit alongside the aggregate. BullMQ uses the outbox ID as the job ID. A worker also enforces idempotency at the database boundary so correctness survives delivery replay. |
| Exact-minute result publication and downtime | Proposed design uses an immutable staged result revision and a centrally enforced release timestamp in an independent read service. An incomplete revision should postpone publication for everyone. No client clock should grant early access. |
| Vendors have throughput ceilings and incomplete receipts | At 100 SMS/s, 900,000 attempts require 150 minutes before retries. Sending in 30 minutes requires an aggregate 500/s. Proposed design uses per-vendor limits, persisted notification intents and channel fallback. A silent drop cannot be inferred reliably from vendor acceptance alone. |
| Marks change after a new key or correction | Proposed scoring pipeline binds the image digest, shift key version and normalisation version. All attendance-eligible sheets must resolve before final publication, including manual review of unreadable sheets. Store raw points as quarter-marks to avoid accumulating rounding error. Define how zero-variance shifts and ties after DOB are treated before publishing. |

## Scenario status

| Brief scenario | Current evidence |
| --- | --- |
| 1 — timeout and duplicate success | Live seeded runner recreates ambiguous capture, rejects an unsigned callback, then verifies settlement and stable reference after a late replay and concurrent retry. It does not wait an hour. |
| 2 — full-size deterministic allocation | A 900,000-candidate in-memory test checks every seat and replays with reversed inputs. The live API runner uses a small seeded roster and compares persisted assignments across two runs. |
| 4 — admit card worker loss | Pending. Next minimum-tier milestone. |
| 7 — interrupted and duplicated sheet uploads | Pending. |
| 10 — revised key and explanation | Pending. |
| 3, 5–6, 8–9, 11–18 | Pending. |

## Known limitations

- Each plan is an immutable draft. A roster count detects partial delivery in this append-only demo, but a real exam needs a versioned closing manifest, a way to review exceptions, and an atomic activation record.
- Inventory is supplied by the operator. Capability pools represent physically disjoint seats, which needs verification at centre onboarding.
- Planning currently sorts the full roster and writes one transaction. Full-size database throughput, memory and worker lease behavior need measurement before a live exam.
- Exhausted BullMQ jobs remain in the failed set. There is no failure dashboard, automated missed-callback sweep, outbox retention or Redis loss recovery procedure yet.
- The prototype uses synthetic IDs, local operator authentication and a simulated payment provider. Candidate accounts and all public role-specific access are future work.

## AI-assisted work

Codex drafted and implemented this milestone, including the data model, allocator and tests. The verification covers TypeScript compilation, deterministic checks at two scales and the live seeded flow. The candidate should review the payment transaction, in-district allocation and tradeoffs before submitting, and update the evidence to match the final repository.
