import { z } from 'zod'
import { examId, profile } from './portal-auth.js'

export const id = z.uuid()
export const district = z.string().regex(/^[A-Z0-9-]{1,24}$/)
export const needs = z.number().int().min(0).max(3)
export const preferences = z.tuple([district, district, district])
  .refine(items => new Set(items).size === 3, 'district preferences must be distinct')

export const application = z.object({ id, needs, preferences, waived: z.boolean(), exam: examId.optional(), profile: profile.optional() }).strict()
export const eligible = application.omit({ waived: true }).extend({
  submittedAt: z.iso.datetime(),
  trace: z.string().optional(),
})
export const pool = z.object({
  id: district,
  center: district,
  district,
  shift: z.number().int().min(1).max(3),
  capabilities: needs,
  capacity: z.number().int().min(1).max(1200),
}).strict()

export const pools = z.array(pool).min(1).max(5400).superRefine((items, context) => {
  const ids = new Set<string>()
  const totals = new Map<string, number>()
  const partitions = new Set<string>()
  const districts = new Map<string, string>()
  for (const item of items) {
    const shift = `${item.center}/${item.shift}`
    const partition = `${shift}/${item.capabilities}`
    const total = (totals.get(shift) ?? 0) + item.capacity
    if (ids.has(item.id) || partitions.has(partition) || total > 1200 ||
        (districts.has(item.center) && districts.get(item.center) !== item.district)) {
      context.addIssue({ code: 'custom', message: 'invalid or overlapping centre inventory' })
      return
    }
    ids.add(item.id)
    partitions.add(partition)
    totals.set(shift, total)
    districts.set(item.center, item.district)
  }
})

export const runRequest = z.object({
  id,
  exam: examId.optional(),
  expectedCount: z.number().int().min(1).max(1_000_000),
  pools,
}).strict()

export type Candidate = z.infer<typeof eligible>
export type Pool = z.infer<typeof pool>
export type RunRequest = z.infer<typeof runRequest>
