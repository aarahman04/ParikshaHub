import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocate } from '../src/allocate.js'
import { pools } from '../src/model.js'
import type { Candidate, Pool } from '../src/model.js'

function candidate(index: number, needs: number, preferences: Candidate['preferences'] = ['A', 'B', 'C']): Candidate {
  return {
    id: `00000000-0000-4000-a000-${index.toString(16).padStart(12, '0')}`,
    submittedAt: new Date(Date.UTC(2026, 11, 5) + index).toISOString(),
    needs, preferences,
  }
}

function pool(id: string, district: string, capabilities = 0, capacity = 1): Pool {
  return { id, center: id, district, shift: 1, capabilities, capacity }
}

function check(roster: Candidate[], inventory: Pool[], plan: ReturnType<typeof allocate>) {
  const applicants = new Map(roster.map(person => [person.id, person.needs]))
  const available = new Map(inventory.map(item => [item.id, item]))
  const taken = new Set<string>()
  for (const seat of plan.seats) {
    const needs = applicants.get(seat.candidateId)
    assert.ok(needs !== undefined, 'candidate cannot have multiple seats')
    applicants.delete(seat.candidateId)
    const item = available.get(seat.poolId)!
    assert.equal(needs & item.capabilities, needs, 'seat must meet all needs')
    assert.ok(seat.ordinal >= 1 && seat.ordinal <= item.capacity, 'seat within capacity')
    const physicalSeat = `${seat.poolId}/${seat.ordinal}`
    assert.ok(!taken.has(physicalSeat), 'seat cannot have multiple candidates')
    taken.add(physicalSeat)
  }
  for (const waiting of plan.waiting) assert.ok(applicants.delete(waiting))
  assert.equal(applicants.size, 0)
}

test('district preference outranks time, followed by time and then candidate ID', () => {
  const older = candidate(1, 0, ['B', 'A', 'C'])
  const winner = candidate(2, 0)
  const tied = { ...candidate(3, 0), submittedAt: winner.submittedAt }
  const inventory = [pool('A1', 'A')]
  const plan = allocate([tied, winner, older], inventory)
  assert.deepEqual(plan.seats, [{ candidateId: winner.id, poolId: 'A1', ordinal: 1 }])
  check([older, winner, tied], inventory, plan)
})

test('an earlier flexible candidate moves to an equivalent in-district seat to fit a scribe', () => {
  // The flexible candidate takes a scribe seat only after a ground-floor seat is full.
  const roster = [candidate(1, 1), candidate(2, 0), candidate(3, 2)]
  const inventory = [pool('A1', 'A', 1), pool('A2', 'A', 2), pool('A3', 'A', 3)]
  const plan = allocate(roster, inventory)
  assert.equal(plan.seats.length, 3)
  check(roster, inventory, plan)
})

test('a flexible candidate moves to another district so a ground-floor candidate is seated', () => {
  // Audit case: the flexible candidate held the only ground-floor seat in A while B had a free regular seat.
  const roster = [candidate(1, 0), candidate(2, 0), candidate(3, 1, ['A', 'C', 'D'])]
  const inventory = [pool('A0', 'A', 0), pool('A1', 'A', 1), pool('B0', 'B', 0)]
  const plan = allocate(roster, inventory)
  assert.deepEqual(plan.waiting, [])
  check(roster, inventory, plan)
  assert.ok(plan.seats.some(seat => seat.candidateId === roster[2].id && seat.poolId === 'A1'))
  assert.equal(allocate(roster.toReversed(), inventory.toReversed()).digest, plan.digest)
})

test('a chain of two moves across districts seats a scribe candidate', () => {
  // A ground-floor candidate holds the only scribe-capable seat; the only other ground-floor seat holds a flexible
  // candidate, who can move to the last regular seat. The single-hop search used to leave the scribe waiting.
  const inventory = [pool('X3', 'A', 3), pool('Y1', 'B', 1), pool('Z0', 'C', 0)]
  const roster = [candidate(0, 1, ['A', 'B', 'C']), candidate(1, 0, ['B', 'A', 'C']), candidate(2, 2, ['A', 'B', 'C'])]
  const plan = allocate(roster, inventory)
  assert.deepEqual(plan.waiting, [])
  check(roster, inventory, plan)
})

test('rejects overlapping inventory and centre-shift capacity over 1,200', () => {
  const regular = pool('A1', 'A', 0, 1200)
  assert.equal(pools.safeParse([regular, { ...regular, id: 'A2' }]).success, false)
  assert.equal(pools.safeParse([regular, { ...regular, id: 'A2', capabilities: 1 }]).success, false)
})

test('500 seeded input sequences preserve seat constraints and replay exactly', () => {
  let seed = 492761
  const roll = (max: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 12) % max
  for (let trial = 0; trial < 500; trial++) {
    const inventory = Array.from({ length: 1 + roll(12) }, (_, i) =>
      pool(`POOL-${i}`, ['A', 'B', 'C'][roll(3)], roll(4), 1 + roll(5)),
    )
    const roster = Array.from({ length: 1 + roll(30) }, (_, i) => {
      const offset = roll(3)
      return candidate(i, roll(4), [
        ['A', 'B', 'C'][offset], ['A', 'B', 'C'][(offset + 1) % 3], ['A', 'B', 'C'][(offset + 2) % 3],
      ])
    })
    const plan = allocate(roster, inventory)
    check(roster, inventory, plan)
    assert.deepEqual(allocate(roster.toReversed(), inventory.toReversed()), plan)
  }
})

test('900,000 candidates, 450 centres, 30 districts, three shifts, deterministic in memory', () => {
  const district = (i: number) => `D${i % 30}`
  const inventory: Pool[] = []
  for (let center = 0; center < 450; center++) {
    for (const shift of [1, 2, 3]) {
      for (const [capabilities, capacity] of [610 + (shift === 1 ? 5 : 0), 20, 25, 10].entries()) {
        inventory.push({
          id: `C${center}-${shift}-${capabilities}`, center: `C${center}`, district: district(center),
          shift, capabilities, capacity,
        })
      }
    }
  }
  pools.parse(inventory)
  const roster = Array.from({ length: 900_000 }, (_, i) => candidate(
    i, Math.floor(i / 30) % 83 < 3 ? Math.floor(i / 30) % 83 + 1 : 0,
    [district(i), district(i + 1), district(i + 2)],
  ))
  const plan = allocate(roster, inventory)
  assert.equal(plan.seats.length, 900_000)
  assert.equal(plan.waiting.length, 0)
  check(roster, inventory, plan)
  assert.equal(allocate(roster.toReversed(), inventory.toReversed()).digest, plan.digest)
})
