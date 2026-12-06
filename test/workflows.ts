import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { operatorToken } from '../src/http.js'
import { accessToken } from '../src/portal-auth.js'
import { demoPools, districts, fixtureId, fixturePhoto } from '../src/fixtures.js'
import { baseKey } from '../src/omr.js'
import type { Papers } from '../src/omr.js'

const apps = process.env.APPLICATIONS_URL ?? 'http://applications:3000'
const alloc = process.env.ALLOCATION_URL ?? 'http://allocation:3000'
const scoring = process.env.SCORING_URL ?? 'http://scoring:3000'
const results = process.env.RESULTS_URL ?? 'http://results:3000'
const gateway = process.env.GATEWAY_URL ?? 'http://gateway:3000'
const [scenario = 'all', seed = 'sample'] = process.argv.slice(2)
const seedDemo = scenario === 'seed'
const exam = seedDemo ? 'demo' : `test-${createHash('sha256').update(seed).digest('hex').slice(0, 12)}`
const trace = `run-${exam}`

async function call(url: string, method = 'GET', body?: object, token = operatorToken) {
  const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`,
    'content-type': 'application/json', 'x-trace-id': trace },
  body: JSON.stringify(body), signal: AbortSignal.timeout(8000) })
  return { status: response.status, body: await response.json() }
}
async function ok(url: string, method = 'GET', body?: object, token?: string) {
  const value = await call(url, method, body, token)
  assert.ok(value.status < 300, `${method} ${url} ${value.status} ${JSON.stringify(value.body)} (trace ${trace})`)
  return value.body
}
async function waitFor<T>(label: string, fn: () => Promise<T>, ready: (value: T) => boolean) {
  // A first start on a slow machine can take minutes to bring every service up, so the seed waits longer.
  const end = Date.now() + Number(process.env.WAIT_SECONDS ?? (seedDemo ? 180 : 45)) * 1000
  let last: unknown
  while (Date.now() < end) {
    try {
      const value = await fn()
      if (ready(value)) return value
      last = value
    } catch (error) {
      last = String(error)
    }
    await delay(150)
  }
  throw new Error(`Timed out on ${label}: ${JSON.stringify(last).slice(0, 900)}`)
}
const route = {
  roster: `${alloc}/cycles/${exam}/roster`,
  scans: `${scoring}/cycles/${exam}/scans`,
  key: `${scoring}/cycles/${exam}/keys`,
  scores: `${scoring}/cycles/${exam}/scoring`,
  publications: `${results}/cycles/${exam}/publications`,
  clock: `${results}/cycles/${exam}/clock`,
  result: (id: string) => `${results}/candidates/${id}/results/${exam}`,
  card: (id: string) => `${alloc}/candidates/${id}/card`,
}
type Seat = { id: string; shift: number; card: string; centre: string; seat: string }
type Person = { id: string; shift: number; birthDate: string; name: string }
const target = (n: number) => {
  if (n !== 1 || seedDemo) return fixtureId(`${exam}/candidate/${n}`)
  for (let trial = 0; ; trial++) {
    const candidate = fixtureId(`${exam}/drop/${trial}`)
    const code = createHash('sha256').update(candidate).digest('hex').slice(0, 8)
    if (parseInt(code, 16) % 50 === 0) return candidate
  }
}
const people: Person[] = Array.from({ length: 12 }, (_, n) => ({ id: target(n), shift: n % 3 + 1,
  birthDate: `199${n % 8}-03-17`, name: ['Asha Rao', 'Mira Sen', 'Dev Iyer', 'Ravi Das'][n % 4] + (n > 3 ? ` ${n + 1}` : '') }))
const detail = (test: string, message: string) => console.log(`Scenario ${test} PASS — ${message}`)
const includes = (s: string) => scenario === 'all' || scenario === s

async function activate() {
  for (const [index, person] of people.entries()) {
    const pref = [0, 1, 2].map(step => districts[(index + step) % 3])
    const created = await call(`${apps}/applications`, 'POST', { id: person.id, exam, preferences: pref,
      needs: index % 4, waived: index > 0, profile: { birthDate: person.birthDate, name: person.name } })
    assert.ok([201,409].includes(created.status), JSON.stringify(created))
  }
  await ok(`${apps}/applications/${people[0].id}/pay`, 'POST', {}, accessToken(people[0].id))
  const roster = await waitFor('eligible applicants', () => ok(route.roster), body => body.eligible === people.length)
  if (!roster.runId) {
    await ok(`${apps}/cycles/${exam}/close`, 'POST')
    await waitFor('sealed intake event', () => ok(route.roster), body => body.closed && body.expected === people.length)
    const endpoint = `${alloc}/allocation-runs`
    const id = fixtureId(`${exam}/allocation`)
    await ok(endpoint, 'POST', { id, exam, expectedCount: people.length, pools: demoPools })
    await waitFor('allocation draft', () => ok(`${endpoint}/${id}`), run => Boolean(run.digest))
    if (seedDemo || includes('5')) {
      await ok(`${route.card(people[0].id).replace(/\/card$/, '')}/photo`, 'PUT', { image: fixturePhoto(61) })
    }
    await ok(`${endpoint}/${id}/activate`, 'POST', { crashOnce: includes('4') })
  }
  const ready = await waitFor('every card to become ready', () => ok(route.roster), body => body.ready === people.length)
  assert.equal(ready.candidates.length, people.length)
  const occupied = new Set()
  for (const person of people) {
    const card = await ok(route.card(person.id), 'GET', undefined, accessToken(person.id))
    assert.equal(card.shift, person.shift)
    assert.ok(card.token)
    assert.ok(!occupied.has(card.token))
    occupied.add(card.token)
    assert.deepEqual(await ok(`${alloc}/verify/${card.token}`), { valid: true, state: 'ready' })
  }
  if (includes('4') && ready.crashes === 1) detail('4', 'worker was killed after writing a PDF, then all 12 distinct cards became ready')
  else if (includes('4')) throw new Error('No worker-crash latch. Use a fresh seed reserved for scenario 4.')
  if (includes('5')) {
    const person = people[0]
    const candidate = `${alloc}/candidates/${person.id}`
    const old = await ok(route.card(person.id))
    const other = await ok(route.card(people[1].id))
    const image = fixturePhoto(131)
    const photo = await ok(`${candidate}/photo`, 'PUT', { image }, accessToken(person.id))
    assert.equal(photo.accepted, true)
    const replacement = await waitFor('replacement PDF', () => ok(route.card(person.id)), card => card.state === 'ready')
    const again = await ok(`${candidate}/photo`, 'PUT', { image })
    assert.equal(again.accepted, true)
    assert.equal((await ok(route.card(person.id))).token, replacement.token)
    if (replacement.token !== old.token) assert.deepEqual(await ok(`${alloc}/verify/${old.token}`), { valid: false, state: 'replaced' })
    assert.equal((await ok(route.card(people[1].id))).token, other.token)
    const pdf = await fetch(`${candidate}/card.pdf`, { headers: { authorization: `Bearer ${accessToken(person.id)}` } })
    assert.equal(pdf.status, 200)
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF')
    detail('5', 'same-photo retry stays on one PDF and replacing the photo changes only its own card')
  }
  await waitFor('frozen roster at scan hub', () => ok(route.scans), body => body.expected === people.length)
  return ready.candidates as Seat[]
}

async function upload(person: Person, raw: Buffer, interrupted = false, expectedState = 'accepted') {
  const sha = createHash('sha256').update(raw).digest('hex')
  const session = `${scoring}/uploads/${exam}/${person.id}/${sha}`
  const opened = await ok(session, 'PUT', { size: raw.length })
  const half = Math.floor(raw.length / 2)
  const first = { data: raw.subarray(0, half).toString('base64') }
  await ok(`${session}/chunks/0`, 'PUT', first)
  if (opened.state === 'uploading' && interrupted) {
    assert.equal((await call(`${session}/complete`, 'POST')).status, 409)
    assert.deepEqual((await ok(session)).chunks, [{ offset: 0, size: half }])
  }
  await ok(`${session}/chunks/${half}`, 'PUT', { data: raw.subarray(half).toString('base64') })
  await Promise.all([ok(`${session}/complete`, 'POST'), ok(`${session}/complete`, 'POST')])
  await waitFor('upload processing', () => ok(session), value => value.state === expectedState)
  return { sha, session }
}

async function scan(seats: Seat[]) {
  const absence = (person: Person) => `${scoring}/cycles/${exam}/absences/${person.id}`
  if (includes('15')) {
    // Absent first: the scan hub must refuse a sheet until the absence is withdrawn.
    await ok(absence(people[2]), 'PUT', { reason: 'Did not report to the centre' })
    const { data } = await ok(`${scoring}/fixture-sheet`, 'POST', { shift: people[2].shift, candidate: people[2].id })
    const sha = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')
    assert.equal((await call(`${scoring}/uploads/${exam}/${people[2].id}/${sha}`, 'PUT', { size: 10 })).status, 409)
    await ok(absence(people[2]), 'DELETE')
  }
  // Sheet first: once an upload has started, neither an absence nor a centre cancellation may land.
  // This runs before any other sheet in the cycle, so only the half-sent upload can cause the refusals.
  if (includes('15') || includes('3')) {
    const { data } = await ok(`${scoring}/fixture-sheet`, 'POST', { shift: people[1].shift, candidate: people[1].id })
    const raw = Buffer.from(data, 'base64')
    const session = `${scoring}/uploads/${exam}/${people[1].id}/${createHash('sha256').update(raw).digest('hex')}`
    await ok(session, 'PUT', { size: raw.length })
    await ok(`${session}/chunks/0`, 'PUT', { data: raw.subarray(0, Math.floor(raw.length / 2)).toString('base64') })
    if (includes('15')) assert.equal((await call(absence(people[1]), 'PUT', { reason: 'Marked absent by mistake' })).status, 409)
    if (includes('3')) {
      const centre = seats.find(seat => seat.id === people[1].id)!.centre
      const cancelled = await call(`${alloc}/cycles/${exam}/centres/${centre}/cancel`, 'POST', { reason: 'Flooded venue' })
      assert.equal(cancelled.status, 409, JSON.stringify(cancelled.body))
    }
  }
  if (includes('16')) {
    const corrupt = await upload(people[0], Buffer.from('corrupted answer sheet fixture'), true, 'review')
    assert.ok((await ok(route.scans)).reviews.some((item: { sha: string }) => item.sha === corrupt.sha))
  }
  for (const [index, person] of people.entries()) {
    const { data } = await ok(`${scoring}/fixture-sheet`, 'POST', { shift: person.shift, candidate: person.id })
    const bytes = Buffer.from(data, 'base64')
    await upload(person, bytes, index === 0)
    if (index === 0) await upload(person, bytes, true)
  }
  const scans = await ok(route.scans)
  assert.equal(scans.accepted, people.length)
  if (includes('7')) detail('7', 'incomplete upload refused; resumed and repeated uploads kept one sheet per candidate')
  if (includes('16')) detail('16', 'corrupt image sent to review, valid sheets continued to ingest')
  if (includes('15')) detail('15', 'an absence blocked the upload, and a started upload blocked the absence')
  if (includes('3')) detail('3', 'a cancelled centre moved its candidates with a notice and the scan hub took the new shift; once a sheet upload had started, cancelling was refused')
}

const reasonOne = 'Initial subject expert key'
const reasonTwo = 'Three answers expanded and question four dropped after objections'
async function buildVersion(version: number) {
  // Passing explicit papers makes the expected rule changes independent of the app’s fixture shortcut.
  const key: Papers = { '1': baseKey(1), '2': baseKey(2), '3': baseKey(3) }
  if (version === 2) for (const shift of ['1','2','3'] as const) {
    for (const q of [0,1,2]) {
      const first = key[shift][q][0]
      key[shift][q] = [first, first === 'D' ? 'A' : 'D']
    }
    key[shift][3] = []
  }
  await ok(route.key, 'PUT', { version, kind: version === 1 ? 'provisional' : 'final',
    reason: version === 1 ? reasonOne : reasonTwo, papers: key, vacancies: 3, crashOnce: version === 1 && includes('11') })
  type Run = { version: number; scored: number; finishedAt: string; crashes: number }
  const scored = await waitFor('fully scored revision', () => ok(route.scores), data =>
    data.runs.some((run: Run) => version === run.version && run.scored === people.length && run.finishedAt))
  if (version === 1 && includes('11')) {
    const run = scored.runs.find((item: Run) => item.version === 1)
    if (run.crashes !== 1) throw new Error('No scoring crash latch. Use a fresh seed reserved for scenario 11.')
    detail('11', `score worker was killed after committing a mark; ${run.scored} marks, each counted once, finished the run`)
  }
  const ready = await waitFor('projected result snapshot', () => ok(route.publications), data =>
    data.publications.some((item: { version: number }) => item.version === version))
  return { key, ready }
}

async function release(rev: number, checkGate: boolean) {
  const state = await ok(route.publications)
  const snapshot = state.publications.find((item: { version: number }) => item.version === rev)
  if (snapshot.published) return
  const ms = snapshot.releaseAt ? new Date(snapshot.releaseAt).getTime() :
    (Math.floor(new Date(state.now).getTime() / 60000) + (checkGate ? 2 : 1)) * 60000
  const time = new Date(ms).toISOString()
  await ok(`${route.publications}/${rev}`, 'PUT', { releaseAt: time })
  if (checkGate) {
    // The demo clock ticks, so stop well short of the release minute.
    await ok(route.clock, 'PUT', { value: new Date(ms - 30000).toISOString() })
    const early = await call(`${route.result(people[0].id)}?revision=${rev}`, 'GET', undefined, accessToken(people[0].id))
    assert.equal(early.status, 404)
  }
  await ok(route.clock, 'PUT', { value: time })
  assert.equal((await ok(route.result(people[0].id))).version, rev)
}

async function objection() {
  const id = fixtureId(`${exam}/objection`)
  const endpoint = `${scoring}/candidates/${people[0].id}/objections`
  const token = accessToken(people[0].id)
  let previous = (await ok(endpoint, 'GET', undefined, token)).find((item: { id: string }) => item.id === id)
  if (!previous || previous.state === 'pending') {
    const data = { exam, id, question: 4, reason: 'Question missing a correct answer.' }
    await Promise.all([ok(endpoint, 'POST', data, token), ok(endpoint, 'POST', data, token)])
    assert.equal((await ok(endpoint, 'GET', undefined, token)).length, 1)
  }
  const decision = `${scoring}/objections/${id}/decision`
  await Promise.all([ok(decision, 'POST', { uphold: true }), ok(decision, 'POST', { uphold: true })])
  await waitFor('refund reflected in objection', () => ok(endpoint, 'GET', undefined, token),
    body => body.some((item: { id: string; state: string }) => item.id === id && item.state === 'upheld'))
  const refund = `${gateway}/objection-payments/${id}/refund`
  assert.deepEqual(await ok(refund, 'PUT'), await ok(refund, 'PUT'))
  detail('9', 'concurrent objection submission and uphold each kept one payment and one refund')
}

async function checkFinal(key: Papers) {
  // Worked out here from the published rules, not with the app's own grade() and rank().
  const marked = people.map(person => {
    const bias = parseInt(person.id.slice(-4), 16) % 23
    const answers = baseKey(person.shift).map(([choice], i) => i < bias ? null : choice)
    let raw = 0, wrong = 0
    key[String(person.shift) as keyof Papers].forEach((accepted, i) => {
      if (!accepted.length || (answers[i] && accepted.includes(answers[i]!))) raw += 1
      else if (answers[i]) { raw -= 0.25; wrong++ }
    })
    return { candidate: person.id, birthDate: person.birthDate, shift: person.shift, raw, wrong }
  })
  const spread = (values: number[]) => {
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    return { mean, sd: Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length) }
  }
  const all = spread(marked.map(row => row.raw))
  const expected = marked.map(row => {
    const own = spread(marked.filter(other => other.shift === row.shift).map(other => other.raw))
    const value = own.sd ? (row.raw - own.mean) / own.sd * all.sd + all.mean : all.mean
    return { ...row, normalised: Number(value.toFixed(2)) }
  }).sort((a, b) => b.normalised - a.normalised || a.wrong - b.wrong ||
    a.birthDate.localeCompare(b.birthDate) || a.candidate.localeCompare(b.candidate))
    .map((row, index) => ({ ...row, rank: index + 1 }))
  for (const person of expected) {
    const token = accessToken(person.candidate)
    const body = await ok(route.result(person.candidate), 'GET', undefined, token)
    assert.equal(body.rank, person.rank)
    assert.equal(body.raw, person.raw)
    assert.equal(body.normalised, person.normalised)
    assert.equal(body.selected, person.rank <= 3)
    assert.equal(body.version, 2)
    assert.equal(body.differences.length, 4)
    assert.equal(body.history.length, 2)
    assert.equal(body.method, 'population-v1')
    assert.match(body.sha, /^[0-9a-f]{64}$/)
  }
  assert.equal((await call(route.result(people[1].id), 'GET', undefined, accessToken(people[0].id))).status, 401)
  detail('10', 'all three shifts rescored against the revised key, normalised, ranked and explained')
  if (includes('12')) detail('12', 'the projection exposed the final snapshot only at the scheduled minute')
  if (includes('13')) {
    const inbox = (candidate: string) => `${results}/candidates/${candidate}/notifications`
    const first = await waitFor('WhatsApp fallback', () => ok(inbox(people[1].id)),
      body => body.some((item: { channel: string; state: string }) => item.channel === 'whatsapp' && item.state === 'reached'))
    assert.deepEqual(first, [{ exam, version: 2, channel: 'sms', state: 'unconfirmed' },
      { exam, version: 2, channel: 'whatsapp', state: 'reached' }])
    await waitFor('every result notice', () => ok(route.publications), data => data.publications[0].reached === people.length)
    detail('13', 'confirmed delivery for all candidates including a deterministic silent SMS loss')
  }
}

assert.ok(['seed','all','3','4','5','7','9','10','11','12','13','15','16'].includes(scenario), 'use all, 3, 4, 5, 7, 9, 10, 11, 12, 13, 15 or 16')
await Promise.all([apps, alloc, scoring, results, gateway].map(base =>
  waitFor(base, () => ok(`${base}/health`), body => Boolean(body.service))))
// Scenario 3, happy path, in a small side cycle: a cancelled centre moves its candidates, and the scan hub follows the new shift.
async function cancelCentre() {
  const cycle = `${exam}-move`
  const ids = Array.from({ length: 4 }, (_, n) => fixtureId(`${cycle}/candidate/${n}`))
  for (const [n, id] of ids.entries()) {
    const created = await call(`${apps}/applications`, 'POST', { id, exam: cycle, preferences: [...districts], needs: 0, waived: true,
      profile: { name: `Moved ${n + 1}`, birthDate: '1995-01-01' } })
    assert.ok([201, 409].includes(created.status), JSON.stringify(created))
  }
  const roster = `${alloc}/cycles/${cycle}/roster`
  await waitFor('side-cycle applicants', () => ok(roster), body => body.eligible === ids.length)
  await ok(`${apps}/cycles/${cycle}/close`, 'POST')
  const run = fixtureId(`${cycle}/allocation`)
  if (!(await ok(roster)).runId) {
    await waitFor('side-cycle intake', () => ok(roster), body => body.closed)
    await ok(`${alloc}/allocation-runs`, 'POST', { id: run, exam: cycle, expectedCount: ids.length, pools: demoPools })
    await waitFor('side-cycle draft', () => ok(`${alloc}/allocation-runs/${run}`), body => Boolean(body.digest))
    await ok(`${alloc}/allocation-runs/${run}/activate`, 'POST')
  }
  await waitFor('side-cycle cards', () => ok(roster), body => body.ready === ids.length)
  await waitFor('side-cycle scan roster', () => ok(`${scoring}/cycles/${cycle}/scans`), body => body.expected === ids.length)
  const card = (id: string) => ok(route.card(id), 'GET', undefined, accessToken(id))
  const before = await card(ids[0])
  const centre = before.relocated ? before.relocated.centre : before.centre
  await ok(`${alloc}/cycles/${cycle}/centres/${centre}/cancel`, 'POST', { reason: 'Venue flooded overnight' })
  const moved = await waitFor('replacement card', () => card(ids[0]), value => value.state === 'ready' && value.centre !== centre)
  assert.deepEqual(moved.relocated, { centre, reason: 'Venue flooded overnight' })
  await waitFor('new shift at the scan hub', () => ok(`${scoring}/cycles/${cycle}/scans`), body =>
    body.missing.find((seat: { candidate: string; shift: number }) => seat.candidate === ids[0])?.shift === moved.shift)
}
if (includes('3')) await cancelCentre()
const seats = await activate()
if (!['4','5'].includes(scenario)) {
  await scan(seats)
  if (!['3','7','15','16'].includes(scenario)) {
    await buildVersion(1)
    await release(1, !seedDemo)
    if (includes('9')) await objection()
    if (!seedDemo && !['9','11'].includes(scenario)) {
      const { key } = await buildVersion(2)
      const inbox = `${gateway}/department/${exam}/inbox`
      const availability = `${gateway}/department/${exam}/availability`
      const previouslyDelivered = (await ok(inbox)).length
      if (!previouslyDelivered) await ok(availability, 'PUT', { online: false })
      await release(2, true)
      await checkFinal(key)
      if (!previouslyDelivered) assert.deepEqual(await ok(inbox), [])
      await ok(availability, 'PUT', { online: true })
      const delivered = await waitFor('department delivery after outage', () => ok(inbox), body => body.length === 1)
      assert.equal(delivered[0].revision, 2)
      assert.equal(delivered[0].selected.length, 3)
      console.log('Signed selection delivery PASS after simulated department outage')
    }
  }
}
if (seedDemo) console.log('Demo ready. Sign in at http://localhost:4178')
