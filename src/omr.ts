import { PNG } from 'pngjs'
import { z } from 'zod'

export const option = z.enum(['A', 'B', 'C', 'D'])
export const answers = z.array(option.nullable()).length(150)
const accepted = z.array(option).max(4).refine(options => new Set(options).size === options.length)
export const papers = z.object({ '1': z.array(accepted).length(150), '2': z.array(accepted).length(150),
  '3': z.array(accepted).length(150) }).strict()
export type Answers = z.infer<typeof answers>
export type Papers = z.infer<typeof papers>
export const baseKey = (shift: number) => Array.from({ length: 150 }, (_, i) => [option.options[(i + shift - 1) % 4]])
const width = 268
const height = 352

function point(question: number, choice: number) {
  return [26 + Math.floor(question / 30) * 47 + choice * 10, 30 + question % 30 * 10] as const
}

export function drawSheet(value: Answers, unreadable = false) {
  const image = new PNG({ width, height })
  image.data.fill(255)
  function black(x: number, y: number) {
    image.data.fill(10, (y * width + x) * 4, (y * width + x) * 4 + 3)
  }
  for (const [left, top] of [[12, 12], [width - 19, 12], [12, height - 19], [width - 19, height - 19]]) {
    for (let y = top; y < top + 7; y++) for (let x = left; x < left + 7; x++) black(x, y)
  }
  for (let q = 0; q < 150; q++) {
    for (const [i, choice] of option.options.entries()) {
      const [x, y] = point(q, i)
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const filled = value[q] === choice || (unreadable && q === 0 && i < 2)
          if (Math.abs(dx) === 2 || Math.abs(dy) === 2 || filled) black(x + dx, y + dy)
        }
      }
    }
  }
  return PNG.sync.write(image)
}

export function readSheet(bytes: Buffer): Answers {
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw new Error('The image does not match the generated OMR sheet size.')
  }
  const image = PNG.sync.read(bytes)
  const dark = (x: number, y: number) => image.data[(y * width + x) * 4] < 80
  if (![[15, 15], [width - 16, 15], [15, height - 16], [width - 16, height - 16]].every(([x, y]) => dark(x, y))) {
    throw new Error('The OMR alignment marks are incomplete.')
  }
  return Array.from({ length: 150 }, (_, q) => {
    const marked = option.options.filter((_, i) => dark(...point(q, i)))
    if (marked.length > 1) throw new Error(`Question ${q + 1} has ambiguous marks.`)
    return marked[0] ?? null
  })
}

export function grade(read: Answers, key: Papers['1']) {
  let points = 0
  let correct = 0
  let wrong = 0
  let blank = 0
  for (const [i, accepted] of key.entries()) {
    const answer = read[i]
    if (!accepted.length || (answer !== null && accepted.includes(answer))) {
      points += 4
      correct++
    } else if (answer) {
      points--
      wrong++
    } else {
      blank++
    }
  }
  return { points, correct, wrong, blank }
}

type RankedInput = { candidate: string; shift: number; birthDate: string; points: number; wrong: number }
export function rank<T extends RankedInput>(rows: T[]) {
  const byShift = new Map<number, number[]>()
  for (const row of rows) {
    const marks = byShift.get(row.shift) ?? []
    marks.push(row.points / 4)
    byShift.set(row.shift, marks)
  }
  function stats(values: number[]) {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length
    const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length)
    return { mean, sd, count: values.length }
  }
  const shiftStats = new Map(Array.from(byShift, ([shift, points]) => [shift, stats(points)]))
  const overall = stats(rows.map(row => row.points / 4))
  const ranking = rows.map(row => {
    const group = shiftStats.get(row.shift)!
    const mark = group.sd ? ((row.points / 4 - group.mean) / group.sd) * overall.sd + overall.mean : overall.mean
    return { ...row, normalised: Number(mark.toFixed(2)) }
  }).sort((a, b) => b.normalised - a.normalised || a.wrong - b.wrong ||
    a.birthDate.localeCompare(b.birthDate) || a.candidate.localeCompare(b.candidate))
  return { stats: { overall, shifts: Object.fromEntries(shiftStats), method: 'population-v1' },
    ranking: ranking.map((row, index) => ({ ...row, rank: index + 1 })) }
}
