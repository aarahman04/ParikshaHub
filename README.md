<p align="center"><img src="web/public/logo.svg" width="88" alt="ParikshaHub logo"></p>

# ParikshaHub

A local recruitment examination platform for the fictional Saptagiri State Recruitment Board. The demo covers application intake, simulated payments and waivers, seat allocation, admit cards, scanned answer sheets, key objections, revised scoring, scheduled publication, final selection and simulated notices.

## Quick start

You need **Git** and **Docker Desktop** (running, with about 4 GB of memory for Docker). Nothing else: Node, PostgreSQL and Redis all run inside containers. Port 4178 must be free.

Open a terminal (in VS Code: **Terminal → New Terminal**, or Ctrl+`) and run:

```sh
git clone https://github.com/aarahman04/ParikshaHub.git
cd ParikshaHub
docker compose up -d --build
```

The first start builds the image and downloads PostgreSQL, Redis and SeaweedFS, which takes a few minutes. A `seed` container then loads a sample exam called `demo` and exits. Wait for it:

```sh
docker compose wait seed
```

When it prints `exited with status code 0`, the demo is ready. Open **http://localhost:4178**.

| Task | Command |
| --- | --- |
| See what is running | `docker compose ps` |
| Follow the logs | `docker compose logs -f` |
| Stop, keeping data | `docker compose stop` (start again with `docker compose start`) |
| Remove everything and start clean | `docker compose down -v`, then `docker compose up -d --build` |
| Seed exited with a status other than 0 | Close any ParikshaHub tab left open from an earlier run (it can act on the `demo` cycle while it is being seeded), then `docker compose down -v` and `docker compose up -d --build` |

## Try it

The home page offers two clean runs. Each makes a new exam cycle, so nothing collides with earlier runs.

- **Start as a candidate.** Apply, pay ₹500 in a practice checkout (the UPI QR code approves itself after six seconds), and the board's steps then run on their own with a countdown: sample applicants join, seats and an admit card are issued, you fill and hand in your answer sheet, the provisional result appears, you may object to an answer, and the final result shows your marks, rank and selection. About four minutes.
- **Start as the board.** An empty exam opens. On each page a blue **What to do here** box names the next button and outlines it: add applicants, close intake, issue cards, fill answer sheets, publish and release keys, decide an objection, and release the final result.

Both have **Start over**, which begins again as a new person or a new exam. The seeded `demo` cycle is used by the automated checks; use a new run for your own testing.

| Role | How to enter |
| --- | --- |
| Board operator, finance, scanning operator and subject expert | Choose **Open the local demo**, or enter `local-demo-operator`. The prototype uses one staff role. |
| Candidate | Choose **New application** once per person. Every person created in a browser is listed on the sign-in page and in the **Person** switcher. **Use demo candidate** opens a finished application in the `demo` cycle. |
| Department simulator | Use the signed inbox and outage controls described in [OpenAPI](docs/openapi.yaml). These are internal to the Compose network. |

The seeded cycle already has paid and waived applications, assigned seats, cards, scanned sheets and a published provisional result. In the board workspace, open **Keys and scoring** and publish a revised key. Once scored, use **Publication → Release now (demo)** to advance the test clock. Look for the final result and notices in the candidate portal.

To drive both sides by hand, choose **Run the board myself** in the portal, apply as several people under one cycle name, then type that name in **Exam cycle** at the top of the board. In the portal, **Pay ₹500** opens a practice checkout with a UPI QR code (approved after six seconds) or net banking. Ticking **Test a fault** there, then pressing **Bank sends its confirmation twice**, reproduces scenario 1. In that manual mode, while a step waits on the board, the candidate page says so and links to the right board page. On **Answer sheets** the board fills in each person's marks, can drop the connection halfway and resume, and can send the same sheet twice. **Keys and scoring** edits the key question by question: change the answer, accept two answers, or drop it. **Jobs and failures** shows every queue, failed attempts and retries live, and lists the commands for killing a worker. The candidate QR verification page can be opened without signing in. [The testing guide](docs/testing-guide.md) has the full walkthrough.

## Verify with Docker

```sh
docker compose run --rm checks
docker compose run --rm checks node dist/test/scenario-runner.js all fresh-run
docker compose run --rm checks node dist/test/scenario-runner.js 4 another-run
docker compose run --rm checks node dist/test/load.js 2000 50
```

The runner accepts `all`, `1`, `2`, `3`, `4`, `5`, `7`, `9`, `10`, `11`, `12`, `13`, `15` or `16`. Scenario 3 cancels a centre in a side cycle and checks the moved card, its notice and the scan hub's new shift, then checks that cancelling is refused once a sheet upload has started; 11 kills the score worker once after a mark commits; 15 checks that an absence and an upload for the same person exclude each other. Set `WAIT_SECONDS` to give slow machines longer than the 45-second wait (180 for the first-start seed). Use a fresh seed for each fault injection. Reusing a seed rechecks existing records. The seed fixes identities and generated papers. The datastore stamps actual application times.

```sh
docker compose up -d --scale card-worker=2 --scale score-worker=2
docker compose logs -f card-worker score-worker notification-worker
docker compose stop scoring score-worker
docker compose run --rm checks node dist/test/load.js 600 20
docker compose start scoring score-worker
docker compose down
```

Compose preserves PostgreSQL, Redis and object storage volumes when stopped. The clock controls, demonstration credentials, generated candidate records and vendor switches are designed for loopback. Use synthetic data.

## Run your own dataset

[examples/dataset.json](examples/dataset.json) is a small cycle: seven synthetic candidates with district preferences, ground-floor and scribe needs, one waived fee, one unpaid applicant, one absence, marked answers and two objections. Copy it, change the people, answers, keys and vacancies, then run it:

```sh
docker compose run --rm checks node dist/test/dataset.js examples/dataset.json
```

To run a file that is not in the image, pipe it in:

```powershell
Get-Content my-dataset.json -Raw | docker compose run --rm -T checks node dist/test/dataset.js -
```

```sh
docker compose run --rm -T checks node dist/test/dataset.js - < my-dataset.json
```

The runner validates the whole file before it creates anything and lists every problem with its path. It then creates the cycle through the same service APIs the portal and the board use: applications and fees, intake close, allocation (with your `centres`, or the sample pools), cards, sheets or absences, the provisional key and its release, objections and decisions, and the final key and its release. It prints a table of each candidate's seat, marks, rank and selection, the board link, and the access code for each candidate. It exits non-zero and lists what failed. Record IDs come from the cycle name and each row's `ref`, so running the same file again resumes the cycle without duplicating anyone. Use a new `exam` name for a clean run.

Each shift sits a different paper, so answers are marked against the key for the shift the candidate is seated in. Without `provisionalKey`, the sample key is used, and it differs by shift. Answers are written onto the app's own OMR sheet template, so the file gives marks rather than scanned images. The answer-sheet page shows practice questions from the bundled bank; when your key differs from the printed answer, the page says so and marks follow your key.

## Project notes

- [Testing it yourself](docs/testing-guide.md)
- [Solution and scenario coverage](docs/solution.md)
- [OpenAPI](docs/openapi.yaml)
- [Events and queues](docs/events.md)
- [Operations and measured load](docs/operations.md)

Not deployed: the brief's follow-up allows a local, scaled-down run. Walkthrough video: [docs/walkthrough.mp4](docs/walkthrough.mp4) (6 minutes).
