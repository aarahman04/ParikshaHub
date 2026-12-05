import { performance } from 'node:perf_hooks'
import { accessToken } from '../src/portal-auth.js'
import { fixtureId } from '../src/fixtures.js'

const base = process.env.PORTAL_URL ?? 'http://localhost:4178'
const requests = Number(process.argv[2] ?? 600)
const concurrency = Number(process.argv[3] ?? 20)
if (!Number.isSafeInteger(requests) || !Number.isSafeInteger(concurrency) || requests < 1 || concurrency < 1 ||
  requests > 100000 || concurrency > 500) throw new Error('Use 1–100000 requests and 1–500 concurrent clients.')
const cards = Array.from({ length: 12 }, (_, index) => fixtureId(`demo/candidate/${index}`))
let next = 0
let failures = 0
const samples: number[] = []
const started = performance.now()
await Promise.all(Array.from({ length: concurrency }, async () => {
  for (let i = next++; i < requests; i = next++) {
    const id = cards[i % cards.length]
    const time = performance.now()
    try {
      const response = await fetch(`${base}/api/results/candidates/${id}/results/demo`, {
        headers: { authorization: `Bearer ${accessToken(id)}` }, signal: AbortSignal.timeout(10000),
      })
      await response.arrayBuffer()
      if (!response.ok) failures++
      else samples.push(performance.now() - time)
    } catch { failures++ }
  }
}))
samples.sort((a, b) => a - b)
const quantile = (p: number) => Number(samples[Math.max(Math.ceil(samples.length * p) - 1, 0)]?.toFixed(1)) || null
console.log(JSON.stringify({ requests, concurrency, failures, perSecond: Math.round(requests * 1000 / (performance.now() - started)),
  p50ms: quantile(.5), p95ms: quantile(.95), p99ms: quantile(.99) }, null, 2))
if (failures) process.exitCode = 1
