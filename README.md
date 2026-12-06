# ParikshaHub

A local recruitment examination platform for the fictional Saptagiri State Recruitment Board. The demo covers application intake, simulated payments and waivers, seat allocation, admit cards, scanned answer sheets, key objections, revised scoring, scheduled publication, final selection and simulated notices.

## Start the demo

Run Docker Compose from this folder.

```sh
docker compose up -d --build
```

Open [ParikshaHub](http://localhost:4178) and press **Start the guided run** for a step-by-step walk through one exam. The board workspace is at `/board` and the candidate portal at `/candidate`. The first start downloads images and loads a 12-candidate demo. Use `docker compose logs -f seed` to watch the seed finish.

| Role | How to enter |
| --- | --- |
| Board operator, finance, scanning operator and subject expert | Choose **Enter the local demo**, or enter `local-demo-operator`. The prototype uses one staff role. |
| Candidate | Open **Candidate portal** and choose **Use demo candidate**. New applicants receive their own access code. |
| Department simulator | Use the signed inbox and outage controls described in [OpenAPI](docs/openapi.yaml). These are internal to the Compose network. |

The seeded cycle already has paid and waived applications, assigned seats, cards, scanned sheets and a published provisional result. In the board workspace, open **Keys & scoring** to queue the final demo key. Once scored, use **Publication → Release now (demo)** to advance the test clock. Look for the final result and notices in the candidate portal.

To exercise the full workflow through the UI, apply in cycle `recruitment-01`, save the access code and pay the simulated fee. Open the same cycle in the board workspace, freeze its roster, upload demo sheets, queue the provisional and final keys, then release the chosen revision. **Publication** accepts release times in IST. The candidate QR verification page can be opened without signing in.

## Verify with Docker

```sh
docker compose run --rm checks
docker compose run --rm checks node dist/test/scenario-runner.js all fresh-run
docker compose run --rm checks node dist/test/scenario-runner.js 4 another-run
docker compose run --rm checks node dist/test/load.js 2000 50
```

The runner accepts `1`, `2`, `4`, `5`, `7`, `9`, `10`, `12`, `13` or `16`. Use a fresh seed for each fault injection. Reusing a seed rechecks existing records. The seed fixes identities and generated papers. The datastore stamps actual application times.

```sh
docker compose up -d --scale card-worker=2 --scale score-worker=2
docker compose logs -f card-worker score-worker notification-worker
docker compose stop scoring score-worker
docker compose run --rm checks node dist/test/load.js 600 20
docker compose start scoring score-worker
docker compose down
```

Compose preserves PostgreSQL, Redis and object storage volumes when stopped. The clock controls, demonstration credentials, generated candidate records and vendor switches are designed for loopback. Use synthetic data.

## Project notes

- [Testing it yourself](docs/testing-guide.md)
- [Solution and scenario coverage](docs/solution.md)
- [OpenAPI](docs/openapi.yaml)
- [Events and queues](docs/events.md)
- [Operations and measured load](docs/operations.md)

Public deployment, GitHub remote and walkthrough video are pending.
