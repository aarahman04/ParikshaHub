import { createHash } from 'node:crypto'
import type { Candidate, Pool } from './model.js'

export type Seat = { candidateId: string; poolId: string; ordinal: number }
type Bucket = { capacity: number; assigned: Candidate[][]; count: number; pools: Pool[] }

// Try regular seats first for flexible candidates, and exact matches first for others.
const compatible = [[0, 1, 2, 3], [1, 3], [2, 3], [3]]
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function place(candidate: Candidate, buckets: Array<Bucket | undefined>, visited = 0): boolean {
  for (const mask of compatible[candidate.needs]) {
    const bucket = buckets[mask]
    if (!bucket || (visited & (1 << mask))) continue
    if (bucket.count === bucket.capacity) {
      // All occupants with the same needs have the same alternatives.
      const movable = bucket.assigned.find(group =>
        group.length > 0 && place(group[group.length - 1], buckets, visited | (1 << mask)),
      )
      if (!movable) continue
      movable.pop()
      bucket.count--
    }
    bucket.assigned[candidate.needs].push(candidate)
    bucket.count++
    return true
  }
  return false
}

export function allocate(candidates: Candidate[], inventory: Pool[]) {
  const districts = new Map<string, Array<Bucket | undefined>>()
  for (const pool of [...inventory].sort((a, b) => compare(a.id, b.id))) {
    let buckets = districts.get(pool.district)
    if (!buckets) districts.set(pool.district, buckets = [])
    const bucket = buckets[pool.capabilities] ??= {
      capacity: 0, assigned: [[], [], [], []], count: 0, pools: [],
    }
    bucket.capacity += pool.capacity
    bucket.pools.push(pool)
  }

  const ordered = [...candidates].sort((a, b) =>
    compare(a.submittedAt, b.submittedAt) || compare(a.id, b.id),
  )
  let waiting = ordered
  for (const rank of [0, 1, 2] as const) {
    waiting = waiting.filter(candidate => {
      const buckets = districts.get(candidate.preferences[rank])
      return !buckets || !place(candidate, buckets)
    })
  }

  const fallback = [...districts.keys()].sort(compare)
  waiting = waiting.filter(candidate =>
    !fallback.some(district => place(candidate, districts.get(district)!)),
  )
  // Last resort before waiting: free a compatible seat by moving its latest, most flexible occupant
  // to another district. shortcut: one cross-district hop only; chains of moves are not searched.
  const order = (person: Candidate, skip: string) =>
    [...new Set([...person.preferences, ...fallback])].filter(name => name !== skip && districts.has(name))
  const spare = [...districts.values()].some(buckets => buckets.some(bucket => bucket && bucket.count < bucket.capacity))
  if (spare) waiting = waiting.filter(candidate => !order(candidate, '').some(district => {
    const buckets = districts.get(district)!
    return compatible[candidate.needs].some(mask => {
      const bucket = buckets[mask]
      if (!bucket) return false
      return bucket.assigned.some(group => {
        const occupant = group.at(-1)
        if (!occupant) return false
        group.pop()
        bucket.count--
        if (order(occupant, district).some(other => place(occupant, districts.get(other)!))) {
          bucket.assigned[candidate.needs].push(candidate)
          bucket.count++
          return true
        }
        group.push(occupant)
        bucket.count++
        return false
      })
    })
  }))

  const seats: Seat[] = []
  const digest = createHash('sha256')
  for (const district of fallback) {
    for (const bucket of districts.get(district)!) {
      if (!bucket) continue
      let poolIndex = 0
      let ordinal = 0
      for (const group of bucket.assigned) {
        for (const candidate of group) {
          if (ordinal === bucket.pools[poolIndex].capacity) {
            poolIndex++
            ordinal = 0
          }
          const poolId = bucket.pools[poolIndex].id
          ordinal++
          seats.push({ candidateId: candidate.id, poolId, ordinal })
          digest.update(`${candidate.id} ${poolId} ${ordinal}\n`)
        }
      }
    }
  }
  return { seats, waiting: waiting.map(candidate => candidate.id), digest: digest.digest('hex') }
}
