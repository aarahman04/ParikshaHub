// Runs a reviewer's own dataset through the same service APIs the portal and the board use, in a fresh exam cycle.
//   docker compose run --rm checks node dist/test/dataset.js examples/dataset.json
//   Get-Content my.json -Raw | docker compose run --rm -T checks node dist/test/dataset.js -
// Record IDs are derived from the cycle name and each row's ref, so rerunning the same file resumes instead of duplicating.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { operatorToken } from '../src/http.js'
import { accessToken, examId } from '../src/portal-auth.js'
import { demoPools, fixtureId } from '../src/fixtures.js'
import { pools as poolSchema } from '../src/model.js'
import { baseKey } from '../src/omr.js'

const apps = process.env.APPLICATIONS_URL ?? 'http://applications:3000'
const alloc = process.env.ALLOCATION_URL ?? 'http://allocation:3000'
const scoring = process.env.SCORING_URL ?? 'http://scoring:3000'
const results = process.env.RESULTS_URL ?? 'http://results:3000'
const portal = process.env.PUBLIC_URL ?? 'http://localhost:4178'

const district = z.string().regex(/^[A-Z0-9-]{1,24}$/)
const marks = z.string().regex(/^[A-D-]{150}$/, '150 characters, A to D, or - for a blank')
const keyEntry = z.string().regex(/^[A-D]{0,4}$/, '"A", "AC" for two accepted answers, or "" to drop the question')
const paper = z.array(keyEntry).length(150)
const papers = z.object({ '1': paper, '2': paper, '3': paper }).partial()
const dataset = z.object({
  exam: examId,
  vacancies: z.number().int().min(1).max(3200),
  centres: poolSchema.optional(),
  candidates: z.array(z.object({
    ref: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
    name: z.string().trim().min(2).max(80),
    birthDate: z.iso.date(),
    preferences: z.tuple([district, district, district]).refine(items => new Set(items).size === 3, 'three different districts'),
    needs: z.enum(['none', 'ground-floor', 'scribe', 'both']).default('none'),
    fee: z.enum(['paid', 'waived', 'unpaid']).default('paid'),
    answers: marks.optional(),
    absent: z.string().trim().min(5).max(300).optional(),
  }).strict()).min(1).max(1500),
  provisionalKey: papers.optional(),
  finalKey: papers.optional(),
  objections: z.array(z.object({ candidate: z.string(), question: z.number().int().min(1).max(150),
    reason: z.string().trim().min(5).max(300), uphold: z.boolean() }).strict()).default([]),
}).strict().superRefine((value, context) => {
  const refs = new Set<string>()
  const known = new Set((value.centres ?? demoPools).map(pool => pool.district))
  value.candidates.forEach((person, index) => {
    if (refs.has(person.ref)) context.addIssue({ code: 'custom', path: ['candidates', index, 'ref'], message: 'duplicate ref' })
    refs.add(person.ref)
    person.preferences.forEach((name, rank) => { if (!known.has(name)) context.addIssue({ code: 'custom',
      path: ['candidates', index, 'preferences', rank], message: `no centre in district ${name}` }) })
    if (person.fee !== 'unpaid' && !person.answers === !person.absent) context.addIssue({ code: 'custom', path: ['candidates', index],
      message: 'give either answers or absent (with a reason) for everyone who is seated' })
  })
  value.objections.forEach((item, index) => { if (!refs.has(item.candidate)) context.addIssue({ code: 'custom',
    path: ['objections', index, 'candidate'], message: 'unknown candidate ref' }) })
})
type Dataset = z.infer<typeof dataset>
type Person = Dataset['candidates'][number] & { id: string }

const failures: string[] = []
process.on('uncaughtException', error => {
  console.error(`
Stopped: ${error.message}`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
})
async function call(url: string, method = 'GET', body?: object, token = operatorToken) {
  const response = await fetch(url, { method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-trace-id': `dataset-${input.exam}` } })
    .catch(error => { throw new Error(`${method} ${url.replace(/^https?:\/\//, '')} did not answer (${error.cause?.code ?? error.message}). Is the stack up? Rerun the same file to resume.`) })
  return { status: response.status, body: await response.json().catch(() => ({})) }
}
async function ok(url: string, method = 'GET', body?: object, token?: string) {
  const value = await call(url, method, body, token)
  if (value.status >= 300) throw new Error(`${method} ${url.replace(/^https?:\/\/[^/]+/, '')} answered ${value.status}: ${value.body.error ?? JSON.stringify(value.body)}`)
  return value.body
}
async function until<T>(label: string, read: () => Promise<T>, ready: (value: T) => boolean, seconds = 90) {
  const end = Date.now() + seconds * 1000
  let last: T | undefined
  while (Date.now() < end) {
    last = await read().catch(() => last)
    if (last !== undefined && ready(last)) return last
    await delay(300)
  }
  throw new Error(`Timed out waiting for ${label}. Last state: ${JSON.stringify(last).slice(0, 400)}`)
}
const step = (text: string) => console.log(`\n== ${text}`)
const toPapers = (given: Dataset['provisionalKey'], fallback: Record<'1' | '2' | '3', string[][]>) =>
  Object.fromEntries((['1', '2', '3'] as const).map(shift => [shift, given?.[shift]?.map(entry => [...entry]) ?? fallback[shift]]))

// Read and validate everything before touching any service.
const source = process.argv[2] ?? 'examples/dataset.json'
const parsed = (() => {
  try { return dataset.safeParse(JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'))) } catch (error) {
    console.error(`Could not read ${source}: ${error instanceof Error ? error.message : error}`); process.exit(2)
  }
})()
if (!parsed.success) {
  console.error(`${source} is not a valid dataset. Nothing was created.`)
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.') || '(file)'}: ${issue.message}`)
  process.exit(2)
}
const input = parsed.data
const exam = input.exam
const centres = input.centres ?? demoPools
const people: Person[] = input.candidates.map(person => ({ ...person, id: fixtureId(`${exam}/candidate/${person.ref}`) }))
const byRef = new Map(people.map(person => [person.ref, person]))
const needsCode = { none: 0, 'ground-floor': 1, scribe: 2, both: 3 } as const

step(`Applications for ${people.length} people in cycle ${exam}`)
for (const person of people) {
  const created = await call(`${apps}/applications`, 'POST', { id: person.id, exam, preferences: person.preferences,
    needs: needsCode[person.needs], waived: person.fee === 'waived', profile: { name: person.name, birthDate: person.birthDate } })
  if (![201, 409].includes(created.status)) { failures.push(`${person.ref}: application refused (${created.body.error ?? created.status})`); continue }
  if (person.fee === 'paid') {
    const paid = await call(`${apps}/applications/${person.id}/pay`, 'POST', {}, accessToken(person.id))
    if (paid.status >= 300 && paid.status !== 409) failures.push(`${person.ref}: payment failed (${paid.body.error ?? paid.status})`)
  }
}
const intake = await ok(`${apps}/cycles/${exam}/applications`)
console.log(`  submitted ${intake.submitted}, paid ${intake.paid}, waived ${intake.waived}, unpaid ${intake.pending}`)

step('Close intake at the fee cutoff and allocate seats')
let roster = await ok(`${alloc}/cycles/${exam}/roster?limit=1500`)
if (!roster.runId) {
  await ok(`${apps}/cycles/${exam}/close`, 'POST', { lapseUnpaid: true })
  roster = await until('eligibility to reach the allocator', () => ok(`${alloc}/cycles/${exam}/roster?limit=1500`),
    body => body.closed && body.eligible === body.expected)
  const run = fixtureId(`${exam}/allocation`)
  const draft = await call(`${alloc}/allocation-runs`, 'POST', { id: run, exam, expectedCount: roster.eligible, pools: centres })
  if (draft.status >= 300 && draft.status !== 409) throw new Error(`Allocation refused: ${draft.body.error ?? draft.status}`)
  const plan = await until('the seating plan', () => ok(`${alloc}/allocation-runs/${run}`), body => Boolean(body.digest))
  if (plan.waitingCount) throw new Error(`${plan.waitingCount} candidates have no compatible seat in these centres. Add capacity and rerun.`)
  await ok(`${alloc}/allocation-runs/${run}/activate`, 'POST')
}
roster = await until('every admit card', () => ok(`${alloc}/cycles/${exam}/roster?limit=1500`), body => body.ready === body.eligible)
const seats = new Map<string, { shift: number; centre: string; seat: string }>(roster.candidates.map(
  (row: { id: string; shift: number; centre: string; seat: string }) => [row.id, row]))
const seated = people.filter(person => seats.has(person.id))
console.log(`  ${seated.length} seated, ${people.length - seated.length} not seated (unpaid at the cutoff or refused)`)

step('Answer sheets and absences')
await until('the roster at the scanning hub', () => ok(`${scoring}/cycles/${exam}/scans`), body => body.expected === seated.length)
for (const person of seated) {
  const shift = seats.get(person.id)!.shift
  try {
    if (person.absent) { await ok(`${scoring}/cycles/${exam}/absences/${person.id}`, 'PUT', { reason: person.absent }); continue }
    const answers = [...person.answers!].map(mark => mark === '-' ? null : mark)
    const image = await ok(`${scoring}/fixture-sheet`, 'POST', { candidate: person.id, shift, answers })
    const bytes = Buffer.from(image.data, 'base64')
    const session = `${scoring}/uploads/${exam}/${person.id}/${image.sha}`
    await ok(session, 'PUT', { size: bytes.length })
    for (let offset = 0; offset < bytes.length; offset += 60000) {
      await ok(`${session}/chunks/${offset}`, 'PUT', { data: bytes.subarray(offset, offset + 60000).toString('base64') })
    }
    await ok(`${session}/complete`, 'POST')
  } catch (error) { failures.push(`${person.ref}: sheet not recorded (${error instanceof Error ? error.message : error})`) }
}
const scans = await until('the scanner to read every sheet', () => ok(`${scoring}/cycles/${exam}/scans`),
  body => body.queued === 0 && body.missing.length === 0 || body.review > 0, 120)
if (scans.review) for (const item of scans.reviews) failures.push(`${people.find(person => person.id === item.candidate)?.ref ?? item.candidate}: sheet sent to review (${item.reason})`)
if (scans.missing.length) throw new Error(`${scans.missing.length} seated candidates have neither a sheet nor an absence. Fix the rows above and rerun.`)

const sample = { '1': baseKey(1), '2': baseKey(2), '3': baseKey(3) }
async function publish(version: 1 | 2, papersValue: object, reason: string) {
  const current = await ok(`${scoring}/cycles/${exam}/scoring`)
  if (!current.runs.some((run: { version: number }) => run.version === version)) {
    await ok(`${scoring}/cycles/${exam}/keys`, 'PUT', { version, kind: version === 1 ? 'provisional' : 'final', reason, vacancies: input.vacancies, papers: papersValue })
  }
  await until(`marking against key ${version}`, () => ok(`${scoring}/cycles/${exam}/scoring`),
    body => body.runs.some((run: { version: number; finishedAt: string | null }) => run.version === version && run.finishedAt))
  const state = await until(`result snapshot ${version}`, () => ok(`${results}/cycles/${exam}/publications`),
    body => body.publications.some((item: { version: number }) => item.version === version))
  const item = state.publications.find((entry: { version: number }) => entry.version === version)
  if (item.published) return
  const releaseAt = item.releaseAt ?? new Date((Math.floor(new Date(state.now).getTime() / 60000) + 1) * 60000).toISOString()
  if (!item.releaseAt) await ok(`${results}/cycles/${exam}/publications/${version}`, 'PUT', { releaseAt })
  await ok(`${results}/cycles/${exam}/clock`, 'PUT', { value: releaseAt })
}

step('Provisional key, marking and release')
const provisional = toPapers(input.provisionalKey, sample)
await publish(1, provisional, 'Provisional key from the dataset')

step(`Objections (${input.objections.length})`)
for (const [index, item] of input.objections.entries()) {
  const person = byRef.get(item.candidate)!
  const id = fixtureId(`${exam}/objection/${index}`)
  try {
    await ok(`${scoring}/candidates/${person.id}/objections`, 'POST', { exam, id, question: item.question, reason: item.reason }, accessToken(person.id))
    await until('the objection fee', () => ok(`${scoring}/candidates/${person.id}/objections`, 'GET', undefined, accessToken(person.id)),
      rows => rows.some((row: { id: string; state: string }) => row.id === id && row.state !== 'pending'))
    await ok(`${scoring}/objections/${id}/decision`, 'POST', { uphold: item.uphold })
  } catch (error) { failures.push(`objection ${index + 1} (${item.candidate}, question ${item.question}): ${error instanceof Error ? error.message : error}`) }
}
await until('objection refunds', () => ok(`${scoring}/cycles/${exam}/scoring`),
  body => !body.objections.some((row: { state: string }) => ['pending', 'filed', 'refund-pending'].includes(row.state)))

step('Final key, marking and release')
// Without a final key in the file, the provisional key is reused with every upheld question dropped.
const upheld = [...new Set(input.objections.filter(item => item.uphold).map(item => item.question))]
const final = input.finalKey ? toPapers(input.finalKey, provisional as typeof sample) :
  Object.fromEntries(Object.entries(provisional).map(([shift, rows]) => [shift, (rows as string[][]).map((row, i) => upheld.includes(i + 1) ? [] : row)]))
await publish(2, final, upheld.length ? `Final key; objections upheld on question ${upheld.join(', ')}` : 'Final key from the dataset')

step('Outcome')
const rows = []
for (const person of people) {
  const seat = seats.get(person.id)
  const result = seat && !person.absent ? await call(`${results}/candidates/${person.id}/results/${exam}`, 'GET', undefined, accessToken(person.id)) : undefined
  const r = result?.status === 200 ? result.body : undefined
  rows.push({ ref: person.ref, name: person.name, fee: person.fee, seat: seat ? `${seat.centre} shift ${seat.shift} seat ${seat.seat}` : 'not seated',
    right: r?.correct ?? '', wrong: r?.wrong ?? '', blank: r?.blank ?? '', marks: r?.raw ?? '', normalised: r?.normalised ?? '',
    rank: r?.rank ?? (person.absent ? 'absent' : ''), selected: r ? (r.selected ? 'yes' : 'no') : '' })
}
console.table(rows)
console.log(`\nBoard: ${portal}/board?cycle=${exam}  (press Open the local demo)`)
console.log('Candidate access codes, for the portal sign-in page:')
for (const person of people) console.log(`  ${person.ref.padEnd(12)} ${accessToken(person.id)}`)
console.log(`\nDataset digest ${createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16)}. Rerun the same file to resume; use a new exam name for a fresh run.`)
if (failures.length) {
  console.log(`\n${failures.length} row(s) did not go through:`)
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
console.log('\nEvery row went through.')
