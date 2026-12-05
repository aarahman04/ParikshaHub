# ParikshaHub

Local first milestone for Algohire's take-home. Three services handle fee capture, application eligibility and draft allocation. Two workers consume events through BullMQ on Redis. PostgreSQL holds service-owned state.

## Run

With a container runtime and Docker Compose, from this directory:

```sh
docker compose up -d --build
```

The Applications, Gateway Simulator and Allocation APIs listen on local ports 3000, 3001 and 3002 respectively. Health endpoints are at `/health`. The local operator token is `local-demo-operator`. Use synthetic data. The APIs are designed to bind to loopback for this milestone.

## Verify

```sh
docker compose run --rm --build checks
docker compose run --rm checks node dist/test/scenarios.js all demo
```

The first command runs allocation tests, including an in-memory 900,000-candidate run. The second uses the live services to create synthetic applicants, inject a timeout, replay a callback, and compare two allocation runs. Replace `all` with `1` or `2` to run one case. Use a fresh seed to inject a new timeout. Replaying a seed uses the same records. For scenario 2, keep the roster fixed between the two runs and on subsequent replays of that seed.

```sh
docker compose up -d --scale eligibility-worker=2 --scale allocation-worker=2
docker compose logs -f application-relay allocation-relay eligibility-worker allocation-worker
```

With Node 22 or newer, `npm ci && npm test` runs the allocation tests without containers. `npm run scenario -- all demo` runs the seeded checks against the local APIs after building.

## Documents

- [Solution and decisions](docs/solution.md)
- [OpenAPI](docs/openapi.yaml)
- [Events and queues](docs/events.md)

Pending assignment work includes admit cards, sheet ingestion, re-scoring and publication. The live deployment, demo logins, load report and walkthrough video are pending.
