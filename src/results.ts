import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { setTimeout as delay } from 'node:timers/promises'
import { Redis } from 'ioredis'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { operator, upstreamHeaders } from './http.js'
import { examId, ownCandidate } from './portal-auth.js'
import { consume, departmentTopic, jobReport, notificationTopic, snapshotTopic } from './queue.js'
import { hashBytes } from './storage.js'
import { consumeDepartment } from './department.js'

// A demo clock set to T keeps running from T, so a later scheduled release still happens on time.
const ticking = sql`value + (clock_timestamp() - set_at)`
const now = (exam: string) => sql`COALESCE((SELECT ${ticking} FROM exam_clocks WHERE exam=${exam}), clock_timestamp())`
const iso = (time: string) => new Date(time).toISOString()
const version = z.number().int().min(1).max(1000)
const kind = z.enum(['provisional', 'final'])
const gateway = process.env.GATEWAY_URL ?? 'http://localhost:3001'
const difference = z.object({ question: z.number().int().min(1).max(150), before: z.array(z.string()),
  after: z.array(z.string()), delta: z.number() })
const entry = z.object({ candidate: z.uuid(), shift: z.number().int().min(1).max(3),
  sha: z.string().regex(/^[a-f0-9]{64}$/), raw: z.number(), correct: z.number(), wrong: z.number(),
  blank: z.number(), normalised: z.number(), rank: z.number().int().positive(),
  selected: z.boolean(), differences: z.array(difference).max(150) })
const snapshot = z.object({ exam: examId, version, kind, reason: z.string(), stats: z.object({
  method: z.string(), overall: z.unknown(), shifts: z.unknown(), vacancies: z.number().int().positive().optional(),
}), entries: z.array(entry).min(1).max(1500), trace: z.string() })
const job = z.object({ exam: examId, version, candidate: z.uuid(), trace: z.string() })

export function resultRoutes() {
  const routes = Router()
  const cache = new Redis({ host: process.env.REDIS_HOST ?? 'localhost', enableOfflineQueue: false,
    maxRetriesPerRequest: 0, commandTimeout: 100 })
  cache.on('error', error => console.warn('results cache', error.message))
  routes.get('/candidates/:id/results/:exam', ownCandidate, async (req, res) => {
    const candidate = z.uuid().parse(req.params.id)
    const exam = examId.parse(req.params.exam)
    const override = z.coerce.number().int().min(1).max(1000).optional().parse(req.query.revision)
    res.set('Cache-Control', 'private, no-store')
    const { rows: history } = await db.execute<{ version: number; kind: string; reason: string; publishedAt: string; method: string }>(sql`
      SELECT s.version,s.kind,s.reason,s.release_at AS "publishedAt",s.stats->>'method' AS method
      FROM result_snapshots s WHERE s.exam=${exam} AND s.release_at <= ${now(exam)}
      AND EXISTS (SELECT 1 FROM result_rows r WHERE r.exam=s.exam AND r.version=s.version AND r.candidate=${candidate})
      ORDER BY s.version DESC`)
    const publication = override ? history.find(item => item.version === override) : history[0]
    if (!publication) {
      res.status(404).json({ error: 'No result has been released for this candidate yet.' })
      return
    }
    const key = `result:${exam}:${publication.version}:${candidate}`
    const cached = await cache.get(key).catch(() => null)
    let result = cached ? entry.parse(JSON.parse(cached)) : undefined
    if (!result) {
      const { rows: [row] } = await db.execute<{ entry: z.infer<typeof entry> }>(sql`SELECT entry FROM result_rows
        WHERE exam=${exam} AND version=${publication.version} AND candidate=${candidate}`)
      result = row.entry
      if (cache.status === 'ready') void cache.set(key, JSON.stringify(result), 'EX', 3600).catch(() => {})
    }
    // How the whole revision ranked, so a candidate can see why they were or were not selected.
    // Provisional revisions select no one, so the cutoff is the mark at the last rank that would be selected.
    const { rows: [field] } = await db.execute<{ candidates: number; selectedCount: number; cutoff: number | null }>(sql`
      WITH v AS (SELECT LEAST(COALESCE((s.stats->>'vacancies')::int, s.selected_count),
          (SELECT count(*) FROM result_rows r WHERE r.exam=s.exam AND r.version=s.version))::int AS n
        FROM result_snapshots s WHERE s.exam=${exam} AND s.version=${publication.version})
      SELECT (SELECT count(*)::int FROM result_rows WHERE exam=${exam} AND version=${publication.version}) AS candidates,
        v.n AS "selectedCount", (SELECT (entry->>'normalised')::float FROM result_rows WHERE exam=${exam}
          AND version=${publication.version} AND (entry->>'rank')::int = v.n) AS cutoff FROM v`)
    res.json({ ...publication, publishedAt: iso(publication.publishedAt), ...result, ...field,
      current: history[0].version === publication.version,
      history: history.map(item => ({ ...item, publishedAt: iso(item.publishedAt) })) })
  })
  routes.get('/candidates/:id/notifications', ownCandidate, async (req, res) => {
    const candidate = z.uuid().parse(req.params.id)
    const { rows } = await db.execute(sql`SELECT exam,version,channel,state FROM notifications
      WHERE candidate=${candidate} ORDER BY version DESC,channel`)
    res.json(rows)
  })
  routes.get('/jobs', operator, async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ at: new Date().toISOString(), topics: await jobReport() })
  })
  routes.get('/cycles/:exam/publications', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows: [clock] } = await db.execute<{ now: string }>(sql`SELECT ${now(exam)} AS now`)
    const { rows } = await db.execute<{ releaseAt: string | null }>(sql`SELECT version,kind,reason,release_at AS "releaseAt",
      COALESCE(release_at <= ${clock.now}::timestamptz,false) AS published,
      selected_count AS selected, (SELECT count(DISTINCT candidate)::int FROM notifications n
        WHERE n.exam=s.exam AND n.version=s.version AND n.state='reached') AS reached
      FROM result_snapshots s WHERE exam=${exam} ORDER BY version DESC`)
    res.json({ now: iso(clock.now), publications: rows.map(row => ({ ...row, releaseAt: row.releaseAt && iso(row.releaseAt) })) })
  })
  // Staff view of every scored candidate in the newest snapshot, released or not.
  routes.get('/cycles/:exam/ranking', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT r.candidate, r.version, s.kind, (r.entry->>'shift')::int AS shift,
        (r.entry->>'raw')::float AS raw, (r.entry->>'normalised')::float AS normalised, (r.entry->>'rank')::int AS rank,
        (r.entry->>'correct')::int AS correct, (r.entry->>'wrong')::int AS wrong, (r.entry->>'blank')::int AS blank,
        (r.entry->>'selected')::boolean AS selected
      FROM result_rows r JOIN result_snapshots s ON s.exam=r.exam AND s.version=r.version
      WHERE r.exam=${exam} AND r.version=(SELECT max(version) FROM result_snapshots WHERE exam=${exam})
      ORDER BY rank LIMIT 1500`)
    res.json(rows)
  })
  routes.get('/cycles/:exam/selections', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT candidate,(entry->>'rank')::int AS rank FROM result_rows
      WHERE exam=${exam} AND version=(SELECT max(version) FROM result_snapshots WHERE exam=${exam} AND kind='final'
        AND release_at <= ${now(exam)}) AND (entry->>'selected')::boolean
      ORDER BY rank`)
    res.json(rows)
  })
  routes.put('/cycles/:exam/publications/:version', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const rev = z.coerce.number().pipe(version).parse(req.params.version)
    const { releaseAt } = z.object({ releaseAt: z.iso.datetime().refine(value => new Date(value).getTime() % 60000 === 0) }).parse(req.body)
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${exam}))`)
      const { rows: [existing] } = await tx.execute<{ release_at: string | null; future: boolean }>(sql`
        SELECT release_at, ${releaseAt}::timestamptz >= date_trunc('minute',${now(exam)}) +
          interval '1 minute' AS future FROM result_snapshots WHERE exam=${exam} AND version=${rev}`)
      if (!existing) return 404
      if (existing.release_at) return iso(existing.release_at) === new Date(releaseAt).toISOString() ? 202 : 409
      if (!existing.future) return 409
      const check = await tx.execute(sql`SELECT 1 FROM result_snapshots WHERE exam=${exam} AND release_at IS NOT NULL
        AND (version > ${rev} OR release_at >= ${releaseAt}::timestamptz) LIMIT 1`)
      if (check.rows.length) return 409
      await tx.execute(sql`UPDATE result_snapshots SET release_at=${releaseAt} WHERE exam=${exam} AND version=${rev}`)
      return 202
    })
    res.status(outcome).json(outcome === 202 ? { releaseAt } : { error: 'Choose a complete, unscheduled revision and a new future minute.' })
  })
  routes.put('/cycles/:exam/clock', operator, async (req, res) => {
    if (process.env.ALLOW_FAULTS !== 'true') { res.sendStatus(404); return }
    const exam = examId.parse(req.params.exam)
    const { value } = z.object({ value: z.iso.datetime() }).parse(req.body)
    const { rows } = await db.execute<{ value: string }>(sql`INSERT INTO exam_clocks (exam,value) VALUES (${exam},${value})
      ON CONFLICT (exam) DO UPDATE SET value=excluded.value, set_at=clock_timestamp()
      WHERE exam_clocks.value + (clock_timestamp() - exam_clocks.set_at) <= excluded.value RETURNING value`)
    res.status(rows.length ? 200 : 409).json(rows.length ? { value: iso(rows[0].value) } : { error: 'The publication clock only moves forward.' })
  })
  return routes
}

export function consumeSnapshots() {
  consume(snapshotTopic, async body => {
    const data = snapshot.parse(body)
    await db.transaction(async tx => {
      const { rows } = await tx.execute(sql`INSERT INTO result_snapshots (exam,version,kind,reason,stats,selected_count,trace)
        VALUES (${data.exam},${data.version},${data.kind},${data.reason},${JSON.stringify(data.stats)}::jsonb,
          ${data.entries.filter(item => item.selected).length},${data.trace}) ON CONFLICT DO NOTHING RETURNING version`)
      if (!rows.length) return
      await tx.execute(sql`INSERT INTO result_rows
        SELECT ${data.exam},${data.version},(value->>'candidate')::uuid,value
        FROM jsonb_array_elements(${JSON.stringify(data.entries)}::jsonb)`)
    })
  })
}

export async function dispatchPublications() {
  while (true) {
    try {
      await db.transaction(async tx => {
        const { rows } = await tx.execute<{ exam: string; version: number; trace: string; reason: string; release_at: string }>(sql`
          UPDATE result_snapshots s SET notified=true FROM (
            SELECT exam,version FROM result_snapshots WHERE kind='final' AND NOT notified AND release_at <=
              COALESCE((SELECT ${ticking} FROM exam_clocks c WHERE c.exam=result_snapshots.exam),clock_timestamp())
              ORDER BY release_at LIMIT 5 FOR UPDATE SKIP LOCKED
          ) due WHERE s.exam=due.exam AND s.version=due.version RETURNING s.exam,s.version,s.trace,s.reason,s.release_at`)
        for (const data of rows) {
          await tx.execute(sql`INSERT INTO outbox (topic,body) SELECT ${notificationTopic},
            jsonb_build_object('exam',exam,'version',version,'candidate',candidate,'trace',${data.trace}::text)
            FROM result_rows WHERE exam=${data.exam} AND version=${data.version}`)
          const { rows: selected } = await tx.execute(sql`
            SELECT candidate,(entry->>'rank')::int AS rank FROM result_rows
            WHERE exam=${data.exam} AND version=${data.version} AND (entry->>'selected')::boolean ORDER BY rank`)
          await enqueue(tx, departmentTopic, { type: 'SelectionPublished', schemaVersion: 1, exam: data.exam,
            revision: data.version, releasedAt: iso(data.release_at), reason: data.reason, trace: data.trace, selected })
        }
      })
    } catch (error) {
      console.error('publication dispatch retry', error)
    }
    await delay(350)
  }
}

export function consumeNotifications() {
  consumeDepartment()
  consume(notificationTopic, async body => {
    const { exam, version, candidate } = job.parse(body)
    // shortcut: simulator receipts resolve after 250 ms. Production needs a vendor-specific receipt window.
    for (const channel of ['sms', 'whatsapp'] as const) {
      const { rows: [existing] } = await db.execute<{ state: string }>(sql`SELECT state FROM notifications
        WHERE exam=${exam} AND version=${version} AND candidate=${candidate} AND channel=${channel}`)
      if (existing?.state === 'reached') return
      if (existing?.state === 'unconfirmed') continue
      const key = `${exam}-${version}-${candidate}-${channel}`
      const drop = channel === 'sms' && parseInt(hashBytes(Buffer.from(candidate)).slice(0, 8), 16) % 50 === 0
      const endpoint = `${gateway}/deliveries/${key}`
      const sent = await fetch(endpoint, { method: 'PUT', headers: upstreamHeaders,
        signal: AbortSignal.timeout(5000), body: JSON.stringify({ channel, drop }) })
      if (!sent.ok) throw new Error(`Notification vendor returned ${sent.status}`)
      await db.execute(sql`INSERT INTO notifications VALUES (${exam},${version},${candidate},${channel},'sent')
        ON CONFLICT DO NOTHING`)
      await delay(400)
      const read = await fetch(endpoint, { headers: upstreamHeaders, signal: AbortSignal.timeout(5000) })
      if (!read.ok) throw new Error(`Receipt vendor returned ${read.status}`)
      const receipt = z.object({ delivered: z.boolean() }).parse(await read.json())
      const state = receipt.delivered ? 'reached' : channel === 'sms' ? 'unconfirmed' : 'sent'
      await db.execute(sql`UPDATE notifications SET state=${state}
        WHERE exam=${exam} AND version=${version} AND candidate=${candidate} AND channel=${channel} AND state <> 'reached'`)
      if (receipt.delivered) return
      if (channel === 'whatsapp') throw new Error('WhatsApp delivery is unconfirmed')
    }
  }, { concurrency: 40, limiter: { max: 100, duration: 1000 } })
}
