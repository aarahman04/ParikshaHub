# Testing ParikshaHub yourself

This guide walks through the whole exam cycle in the browser, then shows how to check each fix from the December 2026 audit.

## 1. Start the stack

You need Docker Desktop running. From the project folder:

```powershell
docker compose up -d --build
```

The first start takes a few minutes. The `seed` container prepares the demo cycle and then exits. Check that it finished cleanly:

```powershell
docker compose ps -a seed
```

The state should be `Exited (0)`. If it shows a non-zero exit, a service was slow to start. Run the seed again:

```powershell
docker compose up -d seed
```

| What | Where |
| --- | --- |
| Home page and guided run | http://localhost:4178 |
| Board workspace | http://localhost:4178/board |
| Candidate portal | http://localhost:4178/candidate |
| Board access code | `local-demo-operator`, or press **Open the local demo** |
| Demo candidate | Press **Use demo candidate** in the candidate portal (Asha Rao, cycle `demo`) |

## 2. Start here: the guided run

Open http://localhost:4178 and press **Start the guided run**. It walks you through one exam in eight steps, switching between the candidate and the exam board:

1. Apply for the exam (a form, with example details filled in).
2. Pay the ₹500 fee.
3. Close applications.
4. Assign exam seats.
5. Get the admit card, with a working QR code and PDF.
6. Sit the exam and scan the answer sheets.
7. Mark the answers and see your provisional score.
8. Announce the final result and see whether you were selected.

Each step explains what happens in a real exam, asks you to do one thing, and then shows **What happened**. Five other made-up candidates apply alongside you, so there is a real ranking. At the end, **Open it as** opens the candidate portal already signed in as you, and **Open the board for this exam** opens the board on the same exam. Press **Start over** at the top to run a new exam.

On every board page, a blue **What to do here** box says what to do next on that page, with a button to the next page when the stage is finished.

## 3. A quick look with the seeded demo

1. Open the candidate portal and press **Use demo candidate**. You see Asha Rao's paid application, her admit card with its QR code, and her provisional result.
2. Open the board workspace, press **Open the local demo**, and step through the sections in the sidebar. The `demo` cycle has already been through every stage.

The seeded cycle is shared by the automated checks. Use a fresh cycle name for your own testing, as below.

## 4. Run a full cycle of your own by hand

Pick a new cycle name, such as `my-test-1`. Cycle names use lowercase letters, digits and hyphens. A cycle can only be run once, so use a new name each time you start again.

### Apply as several candidates

1. In the board, type the cycle name in **Exam cycle** at the top and press **Open**.
2. Go to **Applications** and press **Open candidate portal**. The portal opens with your cycle filled in.
3. Choose **New application**, fill in a name, date of birth and three different districts, and submit. Copy the access code it shows you: it is the only way back in.
4. Press **Pay ₹500 (demo)**.
5. Sign out and repeat for three or four more candidates. Tick **ground-floor seat** or **scribe** on one of them. Leave one unpaid and one for a fee waiver.

### Close intake and allocate seats

1. In the board, go to **Applications**. Approve a waiver for one unpaid candidate (see fix 7 below).
2. Press **Close intake at fee cutoff** and confirm. Any application still unpaid lapses (fix 2).
3. Go to **Seat allocation** and press **Freeze roster and issue cards**.
4. Go to **Admit cards** and wait until every card is ready. In the candidate portal, each candidate's **Admit card** tab shows a ticket with a QR code and a PDF download.

### Answer sheets, scoring and results

1. If you want to test a centre cancellation (fix 6), do it now, before any sheets are uploaded.
2. Go to **Answer sheets**. Under **Attendance**, record one candidate absent (fix 5). Then press **Upload demo sheets** and wait until the other sheets are accepted.
3. Go to **Keys and scoring**, enter a reason and press **Publish provisional key**. Wait for the run to show as scored.
4. Optional: as a candidate, file an objection on the **Objections** tab. Back on the board, uphold or reject it. You must decide every objection before a revised key can be published.
5. Go to **Publication** and release the provisional revision (fix 3 describes the ways to do this).
6. Back in **Keys and scoring**, publish the final key. Then release the final revision in **Publication**.
7. As a candidate, open the **Result** tab. You see the normalised score, rank, selection status and what changed between revisions.

## 5. Check each fix

### Fix 1: submitting the same application twice

**Before:** pressing Submit twice, or resubmitting after a timeout, created two payable applications.

**Try it:**
1. In the candidate portal, fill in **New application** and double-click **Submit application**.
2. In the board, open **Applications** for that cycle.

**Expected:** **Submitted** went up by one, not two. Each filled-in form carries its own request key, so a repeat of the same submission, including a retry after a timeout, returns the same application and access code. Starting a fresh form creates a new application, because two real people can share a name and date of birth.

### Fix 2: unpaid applications at the fee cutoff

**Before:** intake could not close while any application was unpaid, so one abandoned application blocked the whole cycle.

**Try it:**
1. Leave at least one application unpaid, with at least one paid or waived.
2. In **Applications**, press **Close intake at fee cutoff** and confirm.
3. Sign in as the unpaid candidate.

**Expected:**
- The board reports how many applications lapsed.
- The unpaid candidate's fee card says **Lapsed**, and the pay buttons are gone.
- Seat allocation proceeds with only the paid and waived candidates.

Before lapsing anyone, the board asks the payment gateway whether each pending candidate was actually charged. A candidate whose payment went through but whose confirmation timed out is counted as paid, not lapsed.

### Fix 3: scheduled releases and the demo clock

**Before:** once the demo clock was set, it stood still. A release scheduled for a later minute never appeared unless someone moved the clock again.

**Try it:**
1. In **Publication**, choose a release minute two or three minutes after the **Demo clock** time shown at the top right of the pane, and press **Schedule**. The minute is in IST and is judged against that demo clock, which can be ahead of your own clock if earlier releases moved it forward.
2. Do nothing else, and wait for that minute to pass on the demo clock.

**Expected:** the revision changes to **Released** at its minute, and the candidate can see it. The demo clock shown on the right of the pane keeps advancing.

**Release now (demo)** and **Advance demo clock to release** still work as instant shortcuts.

### Fix 4: ground-floor seats

**Before:** a candidate who could sit anywhere could take the only ground-floor seat in a district. A ground-floor candidate who wanted that district was then left without a seat, even though a regular seat was free elsewhere.

**Try it:** this case needs a tiny seat inventory, so it is covered by an automated test rather than the board:

```powershell
docker compose run --rm checks
```

**Expected:** all tests pass, including "a flexible candidate moves to another district so a ground-floor candidate is seated". Allocation remains deterministic: the same inputs always give the same seating.

### Fix 5: absent candidates

**Before:** scoring waited for an accepted sheet from every candidate, so one genuine absence blocked results for the whole cycle.

**Try it:**
1. After the roster is frozen, go to **Answer sheets**. Under **Attendance**, press **Record absent** next to one candidate.
2. Press **Upload demo sheets**. The absent candidate is skipped.
3. When the other sheets are accepted, go to **Keys and scoring** and publish the provisional key.

**Expected:**
- Scoring runs on the sheets that exist.
- Once the key is published, the absence can no longer be removed.
- The absent candidate gets no result.

An absence can be removed with **Remove** until the first key is published. A candidate with an accepted sheet cannot be marked absent.

### Fix 6: cancelling a centre

**Before:** there was no way to move candidates out of a centre that could not be used.

**Try it:**
1. Before cancelling, sign in as a candidate at the centre you will cancel and download their admit card PDF. Its QR code is the old card.
2. After freezing the roster and before uploading any sheets, go to **Seat allocation** in the board.
3. Under **Centres**, choose that centre, enter a reason, press **Cancel centre and reseat**, and confirm.
4. Open the candidate's **Admit card** tab again.
5. Scan the QR code on the old PDF, or open the link it contains.

**Expected:**
- The centre shows as **Cancelled** with your reason, and its candidates move to compatible free seats elsewhere.
- The moved candidate's new card shows the new centre and shift.
- The old QR code reports that the card is no longer current.
- If any candidate cannot be reseated, nothing changes and the board says how many could not be moved.

Once answer sheets have arrived, the board no longer offers cancellation, because candidates have already sat their paper.

### Fix 7: board fee waivers

**Before:** the server could record a waiver, but the board had no screen for it, and a waived candidate had no access code.

**Try it:**
1. Apply as a candidate and do not pay.
2. In the board, go to **Applications**. Under **Fee waivers**, press **Approve waiver** next to that candidate.
3. Sign in as the candidate with their own access code.

**Expected:** the fee card shows **Waived**, and the candidate is seated like a paid candidate.

### Fix 8: deliveries to recruiting departments

**Before:** nothing showed whether the signed selection list had reached the departments.

**Try it:**
1. Before releasing the final revision, go to **Publication** and press **Simulate department outage**.
2. Release the final revision.
3. Under **Department deliveries**, note the status, then press **End department outage**.

**Expected:** the revision shows **Waiting, retrying** while the department is offline. A few seconds after the outage ends, it changes to **Acknowledged**.

## 6. Automated checks

Unit tests (allocator and answer-sheet reader):

```powershell
docker compose run --rm checks
```

The ten live scenarios cover payment retries, worker crashes, resumed uploads, revised scoring, notifications and the department outage. They need a new run name each time:

```powershell
docker compose run --rm checks node dist/test/scenario-runner.js all my-run-1
```

## 7. Limits that remain

- A payment that reaches the gateway after its application lapsed is refused, but the simulator does not refund it.
- An absent candidate's result page says no result has been released. It does not say they were recorded absent.
- Centre cancellation moves a candidate only once and only before the exam. Reseating after sheets arrive is out of scope.
- The allocator's ground-floor fix tries one move to another district. Chains of moves across several districts are not searched.
