# Local operations and scale

The Compose deployment binds the browser proxy to `127.0.0.1:4178`. Domain APIs, the simulator gateway, PostgreSQL, Redis and S3 are on the Compose network. Database, broker and object data use separate named volumes. Initialisation proves that the object bucket can write and read. A one-shot seed follows the public workflow to a provisional result. This stack contains synthetic data and demo credentials.

## Measured lookups

Run `docker compose run --rm checks node dist/test/load.js REQUESTS CONCURRENCY`. The client rotated through 12 authenticated candidates and read provisional results through the browser proxy. Docker Desktop reported 12 logical CPUs and 7.6 GiB available to its Linux VM. These runs used the same local host and warmed the small set of result entries.

| Request count | Concurrent clients | Responses per second | p50 | p95 | p99 | Failures |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 600 | 20 | 436 | 37.6 ms | 66.2 ms | 188.3 ms | 0 |
| 2,500 | 100 | 615 | 132.5 ms | 222.1 ms | 805.5 ms | 0 |
| 9,000 | 300 | 828 | 327.8 ms | 508.8 ms | 903.5 ms | 0 |
| 600 with Scoring and its worker stopped | 20 | 515 | 32.5 ms | 63.7 ms | 84.8 ms | 0 |

The lookup path serves cached immutable rows after an indexed PostgreSQL publication check. Latency began rising materially by 100 clients. The test exercises the proxy, database gate and cache as a group. Twelve warm result keys do not model a cold state-wide release. The full inventory allocator test processed a synthetic 900,000-person roster twice in about 17 seconds for its combined container test.

## Admit card release

If the average PDF is 80 KB, 900,000 downloads transfer about 72 GB before retries. Forty-eight hours average about 5.2 downloads per second, with a potentially much larger rush when cards open. Generate PDFs ahead of release, scale card workers separately from Scoring, and load-test the initial download burst. Use private regional object storage and edge distribution with brief, authorised URLs in a hosted deployment. Keep QR status live and uncached. Presigned links in a deployed design need short expiry and an explicit answer for a replacement during that expiry.

Track the age and depth of the card queue, render and object-write errors, queued-to-ready duration and QR error rate. Alert when an urgent photo job waits over a minute, or the projected bulk drain crosses the release time. The demo’s portal streams private PDFs through the API and the activation path caps each cycle at 1,500.

## Result day and recovery

Two million lookups in an hour average about 556 per second. Measure the first-minute rush, separate the Results service and datastore from Scoring, and pre-warm the revision’s immutable records with a broader benchmark. Cache only the immutable candidate row. Authorise the request and check publication before serving it. Monitor database connection pool wait, cache errors, 5xx, p95 and p99 from the proxy, and time between snapshot completion and publication.

Nine lakh confirmed deliveries in 30 minutes need at least 500 deliveries per second. A 100 SMS/sec vendor takes at least 150 minutes for 900,000 submissions, even before receipt time and fallback. Contract enough parallel provider capacity to clear the 500/sec requirement with margin, or negotiate a longer delivery window. Measure age of oldest notification, receipts pending by channel, fallback volume, unique candidates reached and outstanding department acknowledgements. Alert if expected drain time exceeds the remaining window and when a job enters the failed set. The local simulator models repeatable silent loss and fast receipts.

At the time gate the complete read model is already committed. If Scoring fails before that, no incomplete snapshot can be scheduled. If Scoring fails after that, existing reads stay available. A late publication must be addressed by an operator with its release schedule and trace data. Each correction creates a new key version and an auditable result revision.

For money, reconcile unknown captures and keep the same order key. Compare captures against eligible applications and investigate conflicting references. Retry known refunds with the original objection ID. Track outbox lag and failed jobs separately from vendor rejects. Keep Postgres backups, Redis AOF and object backups. The local stack has no automated backup, queue replay UI or multi-node failover.

## Illustrative monthly budget

A planning example uses ₹40,000 for two managed PostgreSQL instances, ₹12,000 for a broker/cache, ₹20,000 for APIs and workers, ₹8,000 for storage and transfer and ₹10,000 for monitoring. That totals about ₹90,000 per month before message charges, tax or labour. At assumed prices of ₹0.15 per SMS and ₹0.70 per WhatsApp fallback for 2% of candidates, 900,000 notifications add about ₹147,600 per exam release. These are modelling inputs. Use vendor quotes and peak test results to set an actual budget.
