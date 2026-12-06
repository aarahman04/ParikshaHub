# ParikshaHub design

The first local milestone prioritises the handoffs where last year’s failures occurred. A reviewer can follow one candidate from a durable fee receipt to a private, versioned result through the same interfaces used by the portals and scenario runner.

## Decisions

| Question | Decision |
| --- | --- |
| Which payment signal wins? | A valid captured receipt is final. An absent or timed-out status query leaves it unknown. Duplicate success uses the original reference. A different reference for an already-confirmed application is refused. The simulator stores the capture before simulating a timeout, keyed by the application ID. |
| When does intake close? | A cycle closes once every application is settled or waived, or at the board's fee cutoff, which first asks the gateway about each pending payment and then lapses the applications still unpaid. A lapsed application refuses later payment. The board can approve a waiver for an open, unpaid application. A repeated form submission carries the same request key and returns the same application. Intake sends the final count to Allocation. The roster freezes only when all eligible candidates can be seated and its count matches the sealed intake. A public applicant cannot self-approve a waiver. |
| Does fairness outrank accessibility? | A seat is eligible only if it meets every requested capability. For each preference round, the earlier submission wins. Candidate UUID breaks exact submission-time ties. Within a district, equivalent pool moves can preserve an earlier candidate’s district while finding a compatible seat for another. Remaining candidates try districts in a stable order. |
| How are PDF revisions handled? | An uploaded photo is content-addressed. Its current card is invalidated in the transaction that queues the replacement at higher priority. The public QR returns status only. Candidate downloads check the card before and after reading the object. A downloaded PDF has to be rechecked through its QR. |
| What is a duplicate scan? | A resumable upload is identified by cycle, candidate and SHA-256. Chunk overlaps and changed retries fail. The verified bytes produce at most one canonical sheet per candidate. A new fingerprint for the same candidate goes to review instead of overwriting the canonical sheet. |
| When does review block scoring? | Review blocks scoring if it leaves a roster seat without an accepted sheet or a recorded absence. Scoring proceeds when every roster seat has exactly one of the two, even if a corrupt duplicate remains in review. Attendance locks when the first key is published. An absent candidate gets no result row. |
| How do scores change? | Award points in integer quarters. A question with an empty answer set is dropped and earns one point. For each cycle and key version, keep all shift and overall population statistics. A zero-variance shift maps to the overall mean. Round normalised marks to two decimals before ranking by marks, wrong answers and birth date. UUID gives deterministic order after exact ties. Vacancies go to the first N ranks of a final revision. |
| Exact-minute visibility or delivery? | The results database gates reads on the scheduled minute using its clock. An isolated per-cycle demo clock can jump forward, and then keeps running from the value it was given. Delivery begins after publication and follows confirmation, fallback and department acknowledgement. |
| How are corrections represented? | A later final key makes a new version with a reason and a fresh snapshot. Released snapshots and their schedules are immutable. Earlier versions remain privately accessible with an explicit previous-revision status. The current selection list uses only the latest released final revision. |
| Which broker and object store? | BullMQ on Redis gives independent worker replicas, durable backlog, a global notification limiter, job priority and stalled-job recovery. One PostgreSQL outbox per producer prevents lost handoffs. SeaweedFS exposes a local S3 API so scan bytes, photos and PDFs stay out of tables and their backups. |

## Architecture

```mermaid
flowchart LR
    Browser[Board and candidate portals] --> Web[React / Vite and Express proxy]
    Web --> A[Applications]
    Web --> B[Allocation and cards]
    Web --> C[Scan and scoring]
    Web --> D[Results read model]
    A --> G[Payment and notification simulators]
    A --> Q[(BullMQ / Redis)]
    Q --> EW[Eligibility and allocation workers]
    EW --> B
    B --> Q
    Q --> CW[Card workers]
    CW --> S[(SeaweedFS S3)]
    CW --> B
    Q --> SW[Scan and score workers]
    SW --> C
    SW --> S
    C --> Q
    Q --> PW[Snapshot worker]
    PW --> D
    D --> Q
    Q --> NW[Notification workers]
    NW --> G
    NW --> Dep[Signed department receiver]
```

Each domain has its own PostgreSQL database and credentials. API and worker replicas of the same domain share only that domain’s database. PostgreSQL and Redis each have one local instance. The browser proxy handles same-origin calls. The simulation gateway is internal. The results proxy route depends on the Results service, which has its own immutable projections and Redis-cached result entries. It can answer when Scan and Scoring are down.

Each worker receives a durable job from the outbox relay. The relay uses the outbox UUID as the broker ID and preserves processed jobs. Consumer constraints cover retries after the database commit. Object keys are stable across retries. A killed worker can repeat the object write, then transition that same card to ready. Files and delivery simulators use idempotent operations because local SQL transactions cannot cover remote effects.

## Scenario coverage

| # | Status in this milestone |
| --- | --- |
| 1 | Live fault test for committed capture, timeout, duplicate signed callbacks and status reconciliation. The late callback is replayed without an hour-long wait. |
| 2 | Live fixture tests duplicate allocation requests and deterministic compatible assignments. Separate 900,000-candidate allocator test covers the full inventory shape in memory. |
| 3 | Before any sheet arrives, the board can cancel a centre. Its candidates are reseated in compatible free seats elsewhere, all or nothing, with new cards and invalidated old QR codes. The scan hub receives their new shifts. |
| 4 | Live worker kill after storing a PDF. The same card is recovered without extra ready cards. The full PDF bulk run is outside the 1,500-seat cap. |
| 5 | Live photo reissue, old QR becomes invalid, priority queue path, exact PDF replay after identical photo upload. |
| 6 | Candidates get queued and ready statuses. Simultaneous bulk downloads at thousands of clients are unverified. |
| 7 | Live interrupted upload, resume by offset, concurrent completion and repeat of the same fingerprint. Multi-file imports use one durable upload session per file. |
| 8 | Review queue and transcription endpoint handle multiple marks or corrupt scans. A 3,000-item review load and reviewer assignment remain open. |
| 9 | Live repeat filing, repeated uphold and idempotent refund at fixture scale. |
| 10 | Live revised key changes three accepted answer sets and drops one question per shift. Candidate page exposes prior releases and per-question raw changes. |
| 11 | Per-sheet mark commits can resume after restart. A forced kill during rescoring 300,000 sheets is unverified. |
| 12 | Live injected-clock test checks the minute boundary. A separate local lookup test stops scoring. |
| 13 | Live seeded silent SMS drop, WhatsApp fallback and confirmed delivery at fixture scale. The production 30-minute target needs added vendor capacity. |
| 14 | Numbered final revisions and a signed department selection feed exist. The first final notification is tested against a simulated outage. A real normalisation repair, 40 department inboxes and a day-long outage test remain open. |
| 15 | The board records absences before the first key, and scoring proceeds without those sheets. Versioned offline attendance at the centre remains open. |
| 16 | Live corrupt-sheet isolation, review entry and continued intake. An external notification for review backlog remains open. |
| 17 | Queue names, payloads and receiver carry explicit versions. Side-by-side legacy and new event deployment is unverified. |
| 18 | Source marks and durable outbox retain history. Merit-projection rebuild after deletion remains open. |

## Prototype limits

Live workflow is bounded to 1,500 seated candidates per cycle. Draft allocation can process larger inventories. The end-to-end limit keeps the coordinated roster and result snapshots small while leaving durable work per card, scan and mark. The generated OMR format expects precise PNG alignment. Reviewer input and the sample photo use local fixtures. The PDF uses built-in fonts. Candidate credentials are bearer codes; staff share an operator key. Real deployment needs revocable accounts, per-role permissions, audit access controls, an applicant identity policy, production Unicode fonts and data retention.

Centre cancellation reseats each displaced candidate once, before the exam, and keeps the draft allocation run as the historical record. Candidates are not sent a separate reissue notice; the portal shows the new card. A payment that lands after its application lapsed is refused but not refunded by the simulator. When the allocator would leave a candidate waiting, it tries one move of a more flexible occupant to another district; longer chains of moves are not searched. The board shows the first 100 eligible candidates. Use the roster API’s offset parameter to page through the remainder.

AI assisted implementation and documentation. The verification suite exercises the allocator, scanner, scoring rules and real container handoffs. It records fixture-scale results separately from the in-memory capacity run.
