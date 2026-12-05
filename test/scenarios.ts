import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { operatorToken } from '../src/http.js'

const applications = process.env.APPLICATIONS_URL ?? 'http://127.0.0.1:3000'
const gateway = process.env.GATEWAY_URL ?? 'http://127.0.0.1:3001'
const allocation = process.env.ALLOCATION_URL ?? 'http://127.0.0.1:3002'
const [scenario = 'all', seed = 'default'] = process.argv.slice(2)
const exam = `legacy-${createHash('sha256').update(seed).digest('hex').slice(0, 12)}`
const preferences = ['A', 'B', 'C']
const headers = { authorization: `Bearer ${operatorToken}`, 'content-type': 'application/json' }

function fixtureId(name: string) {
  const hex = createHash('sha256').update(`${seed}/${name}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function call(url: string, method = 'GET', body?: object) {
  const response = await fetch(url, {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  })
  return { status: response.status, body: await response.json() }
}

async function until<T>(description: string, read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const value = await read().catch(() => undefined)
    if (value !== undefined && ready(value)) return value
    await delay(100)
  }
  throw new Error(`timed out waiting for ${description}`)
}

async function payment() {
  const id = fixtureId('payment')
  const candidate = `${applications}/applications/${id}`
  const capture = `${gateway}/captures/${id}`
  const created = await call(`${applications}/applications`, 'POST', { id, exam, preferences, needs: 0, waived: false })
  assert.ok([201, 409].includes(created.status))
  const first = await call(`${candidate}/pay`, 'POST', { timeout: true })
  if (created.status === 201) {
    assert.equal(first.status, 202, 'gateway should commit the capture followed by a timeout')
    assert.equal((await call(candidate)).body.reference, null)
    assert.equal((await call(`${allocation}/eligible/${id}`)).status, 404)
  }
  const stored = await call(capture)
  assert.equal(stored.status, 200)
  assert.equal(stored.body.amountPaise, 50000)
  const rejected = await call(`${applications}/payment-callback`, 'POST', stored.body)
  assert.equal(rejected.status, 401, 'unsigned callback cannot update an application')
  const delivered = await call(`${capture}/deliver`, 'POST')
  assert.equal(delivered.status, 200)
  await until('eligibility after payment', () => call(`${allocation}/eligible/${id}`), value => value.status === 200)
  const replay = await Promise.all([
    call(`${capture}/deliver`, 'POST'),
    call(capture, 'POST', { timeout: true }),
    call(`${candidate}/reconcile`, 'POST'),
  ])
  assert.ok(replay.every(value => value.status === 200))
  assert.equal(replay[1].body.reference, stored.body.reference)
  assert.equal(replay[2].body.reference, stored.body.reference)
  assert.equal((await call(candidate)).body.reference, stored.body.reference)

  const queryId = fixtureId('payment-query')
  const queryApplicant = `${applications}/applications/${queryId}`
  const queryCapture = `${gateway}/captures/${queryId}`
  const queryCreated = await call(`${applications}/applications`, 'POST', {
    id: queryId, exam, preferences, needs: 0, waived: false,
  })
  assert.ok([201, 409].includes(queryCreated.status))
  if (queryCreated.status === 201) {
    const pending = await call(`${queryApplicant}/reconcile`, 'POST')
    assert.equal(pending.status, 202)
    assert.equal((await call(`${queryApplicant}/pay`, 'POST', { timeout: true })).status, 202)
    assert.equal((await call(queryApplicant)).body.reference, null)
  }
  const queried = await call(`${queryApplicant}/reconcile`, 'POST')
  assert.equal(queried.status, 200)
  assert.equal(queried.body.reference, (await call(queryCapture)).body.reference)
  assert.equal((await call(`${queryCapture}/deliver`, 'POST')).status, 200)
  await until('eligibility after gateway status query', () => call(`${allocation}/eligible/${queryId}`), value => value.status === 200)
  console.log('Scenario 1: one capture after timeout, duplicate callback, concurrent retry and status reconciliation')
}

async function seats() {
  const fixtures = [0, 1, 2, 3, 0, 0].map((needs, index) => ({ id: fixtureId(`seat-${index}`), needs }))
  for (const person of fixtures) {
    const created = await call(`${applications}/applications`, 'POST', { ...person, exam, preferences, waived: true })
    assert.ok([201, 409].includes(created.status))
    await until('waived application eligibility', () => call(`${allocation}/eligible/${person.id}`), value => value.status === 200)
    const paid = await call(`${applications}/applications/${person.id}/pay`, 'POST')
    assert.equal(paid.body.status, 'waived')
    assert.equal((await call(`${gateway}/captures/${person.id}`)).status, 404)
  }
  const expectedCount = (await call(`${allocation}/eligible-count?exam=${exam}`)).body.count
  const inventory = [
    { id: 'A0', center: 'A', district: 'A', shift: 1, capabilities: 0, capacity: 3 },
    { id: 'A1', center: 'A', district: 'A', shift: 1, capabilities: 1, capacity: 1 },
    { id: 'A2', center: 'A', district: 'A', shift: 1, capabilities: 2, capacity: 1 },
    { id: 'A3', center: 'A', district: 'A', shift: 1, capabilities: 3, capacity: 1 },
    { id: 'B3', center: 'B', district: 'B', shift: 2, capabilities: 3, capacity: Math.min(1200, expectedCount) },
  ]
  const endpoint = `${allocation}/allocation-runs`
  async function run(label: string, pools: typeof inventory) {
    const id = fixtureId(label)
    const input = { id, exam, expectedCount, pools }
    const duplicates = await Promise.all([call(endpoint, 'POST', input), call(endpoint, 'POST', input)])
    assert.ok(duplicates.every(value => value.status === 202))
    const finished = await until(label, () => call(`${endpoint}/${id}`), value => Boolean(value.body.digest))
    assert.equal(finished.body.allocatedCount, expectedCount)
    assert.equal(finished.body.waitingCount, 0)
    return { id, digest: finished.body.digest }
  }
  const first = await run('first-run', inventory)
  const second = await run('second-run', inventory.toReversed())
  assert.equal(first.digest, second.digest)
  const occupied = new Set()
  for (const person of fixtures) {
    const firstSeat = await call(`${endpoint}/${first.id}/seats/${person.id}`)
    const secondSeat = await call(`${endpoint}/${second.id}/seats/${person.id}`)
    assert.equal(firstSeat.status, 200)
    assert.deepEqual(firstSeat, secondSeat)
    const { poolId, ordinal } = firstSeat.body
    const found = inventory.find(pool => pool.id === poolId)!
    assert.equal(found.capabilities & person.needs, person.needs)
    assert.ok(ordinal >= 1 && ordinal <= found.capacity)
    const key = `${poolId}/${ordinal}`
    assert.ok(!occupied.has(key))
    occupied.add(key)
  }
  console.log(`Scenario 2 (live fixture): ${expectedCount} eligible, identical replay, no overbooked or inaccessible seats`)
}

assert.ok(['all', '1', '2'].includes(scenario), 'use all, 1 or 2')
await Promise.all([applications, gateway, allocation].map(url =>
  until(`${url}/health`, () => call(`${url}/health`), value => value.status === 200),
))
if (scenario === 'all' || scenario === '1') await payment()
if (scenario === 'all' || scenario === '2') await seats()
