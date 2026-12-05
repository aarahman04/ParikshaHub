import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baseKey, drawSheet, grade, rank, readSheet } from '../src/omr.js'

test('150 OMR marks round-trip and ambiguous/corrupt images fail independently', () => {
  const key = baseKey(1)
  const answers = key.map(([choice], i) => i % 5 ? choice : null)
  assert.deepEqual(readSheet(drawSheet(answers)), answers)
  assert.throws(() => readSheet(drawSheet(answers, true)), /ambiguous/)
  assert.throws(() => readSheet(Buffer.from('corrupt')))
})
test('multiple answers, dropped questions, blanks and penalties use exact quarters', () => {
  const key = baseKey(1)
  const marked = key.map(([value]) => value)
  const answers = marked.map((value, i) => i === 4 || i === 5 ? null : i < 3 ? 'D' as const : value)
  key[0] = ['A', 'D']
  key[1] = []
  key[4] = []
  assert.deepEqual(grade(answers, key), { points: 591, correct: 148, wrong: 1, blank: 1 })
})
test('normalisation uses population deviations, then fewer errors and earlier birth for ties', () => {
  const data = [
    { candidate: 'a', shift: 1, birthDate: '2000-10-10', points: 40, wrong: 1 },
    { candidate: 'b', shift: 1, birthDate: '2000-01-01', points: 40, wrong: 1 },
    { candidate: 'c', shift: 2, birthDate: '2001-01-01', points: 80, wrong: 0 },
    { candidate: 'd', shift: 3, birthDate: '2001-01-01', points: 120, wrong: 2 },
    { candidate: 'e', shift: 3, birthDate: '2001-01-02', points: 40, wrong: 3 },
  ]
  const result = rank(data)
  assert.equal(result.stats.overall.mean, 16)
  assert.deepEqual(result.ranking.map(row => row.candidate), ['d','c','b','a','e'])
  assert.deepEqual(result.ranking.map(row => row.normalised), [24,16,16,16,8])
})
