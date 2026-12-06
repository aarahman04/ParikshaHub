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

The state should be `Exited (0)`. If it shows a non-zero exit, close any ParikshaHub tab left open from an earlier run, then start clean:

```powershell
docker compose down -v
docker compose up -d --build
```

| What | Where |
| --- | --- |
| Home page and test steps | http://localhost:4178 |
| Board workspace | http://localhost:4178/board |
| Candidate portal | http://localhost:4178/candidate |
| Board access code | `local-demo-operator`, or press **Open the local demo** |
| Demo candidate | Press **Use demo candidate** in the candidate portal (Asha Rao, cycle `demo`) |

## 2. Start here: two clean runs

The home page at http://localhost:4178 offers two runs. Each one creates its own new exam cycle, so you never land in a cycle someone already used.

**Start as a candidate.** Fill in your name, date of birth, three districts and an optional photo, then pay ₹500 by UPI QR code (it approves itself after six seconds) or net banking. From then on, the board's steps run by themselves, and a blue box at the top says what is happening, with a countdown:

1. Five sample applicants apply alongside you, so the exam has a ranking.
2. The board closes applications and assigns seats. Your admit card appears.
3. Exam day: open the **Exam** tab, choose how many questions you got right and wrong, press **Fill my sheet**, then **Hand in my answer sheet**.
4. The other sheets are uploaded, the provisional key is published, and your provisional result is released.
5. You have 60 seconds to object to an answer on the **Objections** tab (₹100). Press **Close the window now** to skip the wait.
6. The board upholds every objection, refunds the fee, drops those questions in the final key, and releases the final result. The **Result** tab shows your marks, rank, selection and what changed.

The whole run takes about four minutes. **Run the board myself** stops the automatic steps for that exam, so you can do them on the board instead. **Start over** applies again as a new person in a new exam. Every person you created stays listed on the sign-in page and in the **Person** switcher.

**Start as the board.** You open a new, empty exam on the Applications page. On every page, a blue **What to do here** box says what to press next, **Show me** scrolls to it, and that button is outlined:

1. **Add 8 sample applicants**. Eight people apply; one payment is pending and one is unpaid. They appear within seconds.
2. Optionally approve a fee waiver, then **Close intake at fee cutoff**. The unpaid applicant lapses.
3. **Freeze roster and issue cards**, then watch the admit cards finish.
4. **Fill everyone left with sample answers**, or fill one person's sheet by hand.
5. Type a reason and **Publish provisional key**, then **Release now (demo)**.
6. **A candidate objects to question 4**, then **Uphold and refund**.
7. Set Question to 4, press **Drop this question**, type a reason and **Publish revised key**. Then **Release now (demo)**.

**Start a new exam** at the top of the board begins again with an empty exam. The old one stays as it is; type its name in **Exam cycle** to reopen it.

## 3. A quick look with the seeded demo

1. Open the candidate portal and press **Use demo candidate**. You see Asha Rao's paid application, her admit card with its QR code, and her provisional result.
2. Open the board workspace, press **Open the local demo**, and step through the sections in the sidebar. The `demo` cycle has already been through every stage.

The seeded cycle is shared by the automated checks. Use a fresh cycle name for your own testing, as below.

## 4. Run a full cycle of your own by hand

Pick a new cycle name, such as `my-test-1`. Cycle names use lowercase letters, digits and hyphens. A cycle can only be run once, so use a new name each time you start again.

### Apply as several candidates

1. In the board, type the cycle name in **Exam cycle** at the top and press **Open**.
2. Go to **Applications** and press **Open candidate portal**. The portal opens with your cycle filled in.
3. Choose **New application**, fill in a name, date of birth, three different districts and, if you like, a PNG photo, and submit. Without a photo, a portrait with the person's initials is used. The access code is shown once; the browser also remembers each person.
4. Press **Pay ₹500**. A practice checkout opens: the **UPI QR code** tab shows a QR code and approves the payment after six seconds; **Net banking** takes you to a demo bank page with **Approve payment**. Nothing real is charged. For a second person, tick **Test a fault** in the checkout: the fee shows **Payment pending**. Then press **Bank sends its confirmation twice**: the fee becomes **Paid** with one reference.
   After paying, the page shows **Waiting for the exam board** until the board closes applications and assigns seats. Its **Open the board** button goes straight to the board page that moves the person on.
5. Sign out and repeat until you have about six people, with at least two choosing each district first (the first district decides the shift). Tick **Ground-floor seat** or **Scribe** on one of them. Leave one unpaid and one for a fee waiver. To switch people, use the **Person** list at the top or the list on the sign-in page.

### Close intake and allocate seats

1. In the board, go to **Applications**. Approve a waiver for one unpaid candidate (see fix 7 below).
2. Press **Close intake at fee cutoff** and confirm. Any application still unpaid lapses (fix 2).
3. Go to **Seat allocation** and press **Freeze roster and issue cards**.
4. Go to **Admit cards** and wait until every card is ready. In the candidate portal, each candidate's **Admit card** tab shows a ticket with a QR code and a PDF download.

### Answer sheets, scoring and results

1. If you want to test a centre cancellation (fix 6), do it now, before any sheets are uploaded.
2. Go to **Answer sheets**. Press **Absent** next to one person (fix 5). For everyone else press **Fill in sheet**, set how many questions they got **Right** and **Wrong**, press **Fill the sheet** (or type the 150 marks), and press **Scan and upload**.
   - Tick **The connection drops halfway** for one person. Their row shows how many bytes arrived. Press **Resume upload**: only the missing half is sent.
   - Press **Send same sheet again** on a scored person. The hub recognises the repeat and keeps one scored sheet.
   - Tick **Question 1 has two bubbles filled** for one person. The sheet goes to the **Review queue**, which shows the scanned image beside each row's own transcription and reason fields.
3. Go to **Keys and scoring**. Optionally change some questions in the key, enter a reason and press **Publish provisional key**. **Marks and ranking** lists everyone with right, wrong, raw and normalised marks.
4. As a candidate, file an objection on the **Objections** tab. Back on the board, uphold or reject it. You must decide every objection before a revised key can be published.
5. Go to **Publication** and release the provisional revision (fix 3 describes the ways to do this).
6. Back in **Keys and scoring**, add changes for the revised key: choose a question and shift, tick two answers to accept both, or tick none and press **Drop this question**. Publish it, then release the final revision in **Publication**.
7. As a candidate, open the **Result** tab. It moves there by itself when a revision is released. You see the marks breakdown, normalised score, rank out of everyone ranked, the cut-off and why you were or were not selected, and what changed between revisions. **Open my answer sheet** opens a new tab with every question, your answer and the key. The sheet is only served once that revision is released.
8. Open **Jobs and failures** to see each queue and the recent jobs, with their attempts and trace IDs. It lists commands for killing a worker mid-run.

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

Before lapsing anyone, the board asks the payment gateway whether each pending candidate was actually charged. A candidate whose payment went through but whose confirmation timed out is counted as paid, not lapsed. That check and the close run under one lock that payments also take, so a payment cannot slip between them. If a capture still arrives for a lapsed application, the fee is refunded automatically and the fee card says **Lapsed, ₹500 refunded**.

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

**Expected:** all tests pass, including "a flexible candidate moves to another district so a ground-floor candidate is seated" and "a chain of two moves across districts seats a scribe candidate". The allocator searches chains of moves, not just one, before it leaves anyone waiting. Allocation remains deterministic: the same inputs always give the same seating.

### Fix 5: absent candidates

**Before:** scoring waited for an accepted sheet from every candidate, so one genuine absence blocked results for the whole cycle.

**Try it:**
1. After the roster is frozen, go to **Answer sheets**. Under **Attendance**, press **Record absent** next to one candidate.
2. Upload everyone else's sheets. The absent candidate has no upload button.
3. When the other sheets are accepted, go to **Keys and scoring** and publish the provisional key.

**Expected:**
- Scoring runs on the sheets that exist.
- Once the key is published, the absence can no longer be removed.
- The absent candidate gets no result.

An absence can be removed with **Remove** until the first key is published. Once any upload for a candidate has started, even one cut off halfway, they cannot be marked absent; and while an absence is recorded, their sheet upload is refused. Live scenario 15 checks both orders.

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
- The moved candidate's new card shows the new centre and shift, with a notice that their centre changed and why.
- The old QR code reports that the card is no longer current.
- If any candidate cannot be reseated, nothing changes and the board says how many could not be moved.

Once any sheet upload has started, even a partial one, cancellation is refused, because candidates have already sat their paper and the scan hub has fixed their shift. Live scenario 3 checks this.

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

The thirteen live scenarios cover payment retries, a card-worker crash, a score-worker crash, attendance and cancellation conflicts, resumed uploads, revised scoring, notifications and the department outage. The final-result check works out marks, normalisation and ranks itself rather than calling the app's ranking code. They need a new run name each time:

```powershell
docker compose run --rm checks node dist/test/scenario-runner.js all my-run-1
```

On a slow machine, give each wait longer with `WAIT_SECONDS`:

```powershell
docker compose run --rm -e WAIT_SECONDS=120 checks node dist/test/scenario-runner.js all my-run-2
```

To run your own candidates, centres, answers and keys, see **Run your own dataset** in the [README](../README.md#run-your-own-dataset).

## 7. Limits that remain

- An absent candidate's result page says no result has been released. It does not say they were recorded absent.
- Centre cancellation moves a candidate only once and only before the exam. Reseating after sheets arrive is out of scope.
- The answer-sheet page prints practice questions from the bundled bank. A board key that differs is noted on each question, but custom question papers cannot be uploaded.
- The scanner reads only the app's own OMR template. Sheets from another template go to manual review.
