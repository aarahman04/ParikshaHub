import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { equal, operator, operatorToken } from './http.js'
import { examId, trace } from './portal-auth.js'
import { baseKey, grade, papers, rank } from './omr.js'
import type { Answers, Papers } from './omr.js'
import { consume, scoreTopic, snapshotTopic } from './queue.js'
import { objectionRoutes } from './objections.js'

const version = z.number().int().min(1).max(1000)
const revision = z.object({ version, kind: z.enum(['provisional', 'final']),
  reason: z.string().trim().min(5).max(300), papers: papers.optional(),
  vacancies: z.number().int().min(1).max(3200).default(3), crashOnce: z.boolean().default(false) })
type Key = { version: number; kind: 'provisional' | 'final'; papers: Papers; reason: string; vacancies: number }
const shiftKey = (shift: number) => String(shift) as keyof Papers
const json = (value: unknown) => JSON.stringify(value)

export function scoringRoutes() {
  const routes = Router()
  routes.use(objectionRoutes())
  routes.get('/cycles/:exam/scoring', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT k.version, k.kind, k.reason, r.expected_count AS "expectedCount",
      r.finished_at AS "finishedAt", (SELECT count(*)::int FROM marks m
        WHERE m.exam=k.exam AND m.version=k.version) AS scored, (SELECT count(*)::int FROM score_crash_latches l
        WHERE l.exam=k.exam AND l.version=k.version) AS crashes
      FROM answer_keys k JOIN score_runs r ON r.exam=k.exam AND r.version=k.version
      WHERE k.exam=${exam} ORDER BY version DESC`)
    const { rows: objections } = await db.execute(sql`SELECT id,version,question,reason,state FROM objections
      WHERE exam=${exam} ORDER BY version,question,id LIMIT 1500`)
    res.json({ runs: rows, objections })
  })
  routes.get('/cycles/:exam/keys/latest', async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows: [key] } = await db.execute<{ papers?: unknown }>(sql`SELECT version,kind,reason,papers
      FROM answer_keys WHERE exam=${exam} ORDER BY version DESC LIMIT 1`)
    if (!key) { res.status(404).json({ error: 'The board has not published an answer key.' }); return }
    // The answers themselves are staff-only: candidates see a key through their released result, not before it.
    if (!equal(req.get('authorization') ?? '', `Bearer ${operatorToken}`)) delete key.papers
    res.json(key)
  })
  routes.put('/cycles/:exam/keys', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const value = revision.parse(req.body)
    const traceId = trace(req)
    const outcome = await db.transaction(async tx => {
      const { rows: [roster] } = await tx.execute(sql`SELECT exam FROM rosters WHERE exam=${exam} FOR UPDATE`)
      if (!roster) return { status: 409, error: 'Freeze the examination roster first.' }
      const { rows: [last] } = await tx.execute<Key & { finished_at: Date | null }>(sql`
        SELECT k.*, r.finished_at FROM answer_keys k JOIN score_runs r USING (exam,version)
        WHERE exam=${exam} ORDER BY version DESC LIMIT 1`)
      let table = value.papers
      if (!table) {
        table = last ? structuredClone(last.papers) : { '1': baseKey(1), '2': baseKey(2), '3': baseKey(3) }
        if (value.kind === 'final' && last?.kind === 'provisional') {
          for (const shift of ['1', '2', '3'] as const) {
            for (const q of [0, 1, 2]) {
              const first = table[shift][q][0] ?? 'A'
              table[shift][q] = [first, first === 'D' ? 'A' : 'D']
            }
            table[shift][3] = []
          }
        }
      }
      const existing = await tx.execute(sql`SELECT 1 FROM answer_keys WHERE exam=${exam} AND version=${value.version}
        AND kind=${value.kind} AND reason=${value.reason} AND papers=${json(table)}::jsonb AND vacancies=${value.vacancies}`)
      if (existing.rows.length || (last?.version === value.version && !value.papers &&
          last.kind === value.kind && last.reason === value.reason && last.vacancies === value.vacancies)) return { status: 202 }
      if (value.version !== (last?.version ?? 0) + 1 || (last && !last.finished_at) ||
          ((!last) !== (value.kind === 'provisional'))) {
        return { status: 409, error: 'Start with a provisional key. Finish each version before queuing the next.' }
      }
      const open = await tx.execute(sql`SELECT 1 FROM objections WHERE exam=${exam}
        AND state IN ('filed','pending','refund-pending') LIMIT 1`)
      if (open.rows.length) return { status: 409, error: 'Resolve open objections before revising the key.' }
      // Every roster seat needs exactly one of: an accepted sheet, or a recorded absence.
      const { rows: [counts] } = await tx.execute<{ expected: number; unresolved: number }>(sql`
        SELECT (SELECT count(*)::int FROM sheets WHERE exam=${exam}) AS expected,
          (SELECT count(*)::int FROM roster_seats r WHERE r.exam=${exam} AND
            EXISTS (SELECT 1 FROM sheets s WHERE s.exam=r.exam AND s.candidate=r.candidate) =
            EXISTS (SELECT 1 FROM absences a WHERE a.exam=r.exam AND a.candidate=r.candidate)) AS unresolved`)
      if (counts.expected < 1 || counts.unresolved) {
        return { status: 409, error: 'Each candidate on the frozen roster needs an accepted sheet or a recorded absence before scoring.' }
      }
      await tx.execute(sql`INSERT INTO answer_keys (exam,version,kind,papers,reason,vacancies)
        VALUES (${exam},${value.version},${value.kind},${json(table)}::jsonb,${value.reason},${value.vacancies})`)
      await tx.execute(sql`INSERT INTO score_runs (exam,version,expected_count,trace)
        VALUES (${exam},${value.version},${counts.expected},${traceId})`)
      await tx.execute(sql`INSERT INTO outbox (topic,body)
        SELECT ${scoreTopic}, jsonb_build_object('exam',${exam}::text,'candidate',candidate,
          'version',${value.version}::int,'trace',${traceId}::text,'crashOnce',${value.crashOnce}::boolean)
        FROM sheets WHERE exam=${exam}`)
      return { status: 202 }
    })
    res.status(outcome.status).json({ ...outcome, exam, version: value.version })
  })
  return routes
}

type Mark = { candidate: string; shift: number; birthDate: string; sha: string; points: number;
  wrong: number; correct: number; blank: number; answers: Answers }
export function consumeScores() {
  consume(scoreTopic, async body => {
    const job = z.object({ exam: examId, version, candidate: z.uuid(), trace: z.string(), crashOnce: z.boolean().optional() }).parse(body)
    const { exam, version: rev, candidate } = job
    let crash = false
    await db.transaction(async tx => {
      const { rows: [source] } = await tx.execute<{ shift: number; sha: string; answers: Answers; papers: Papers }>(sql`
        SELECT s.sha,s.answers,r.shift,k.papers FROM sheets s
        JOIN roster_seats r USING (exam,candidate) JOIN answer_keys k USING (exam)
        WHERE s.exam=${exam} AND s.candidate=${candidate} AND k.version=${rev}`)
      if (!source) throw new Error('Missing immutable scoring inputs')
      const result = grade(source.answers, source.papers[shiftKey(source.shift)])
      const { rows: written } = await tx.execute(sql`INSERT INTO marks VALUES (${exam},${rev},${candidate},${source.sha},
        ${result.points},${result.wrong},${result.correct},${result.blank}) ON CONFLICT DO NOTHING RETURNING candidate`)
      if (!written.length) return
      // Fault drill: the latch commits with this mark, so the run never finishes without it being counted.
      if (job.crashOnce && process.env.ALLOW_FAULTS === 'true') crash = (await tx.execute(sql`INSERT INTO score_crash_latches
        VALUES (${exam},${rev}) ON CONFLICT DO NOTHING RETURNING exam`)).rows.length > 0
      const { rows: [run] } = await tx.execute<{ expected_count: number; finished_at: Date | null }>(sql`
        SELECT expected_count,finished_at FROM score_runs WHERE exam=${exam} AND version=${rev} FOR NO KEY UPDATE`)
      if (run.finished_at) return
      const { rows: [count] } = await tx.execute<{ total: number }>(sql`SELECT count(*)::int AS total FROM marks
        WHERE exam=${exam} AND version=${rev}`)
      if (count.total !== run.expected_count) return
      const { rows: marks } = await tx.execute<Mark>(sql`SELECT m.candidate,r.shift,r.birth_date::text AS "birthDate",
        m.sha,m.points,m.wrong,m.correct,m.blank,s.answers FROM marks m
        JOIN roster_seats r USING (exam,candidate) JOIN sheets s USING (exam,candidate,sha)
        WHERE m.exam=${exam} AND m.version=${rev} ORDER BY m.candidate`)
      const { rows: keys } = await tx.execute<Key>(sql`SELECT version,kind,papers,reason,vacancies FROM answer_keys
        WHERE exam=${exam} AND version IN (${rev},${rev - 1}) ORDER BY version DESC`)
      const [key, previous] = keys
      const { stats, ranking } = rank(marks)
      const entries = ranking.map(row => {
        const shift = shiftKey(row.shift)
        const differences = previous ? key.papers[shift].flatMap((after, index) => {
          const before = previous.papers[shift][index]
          if (before.length === after.length && before.every(option => after.includes(option))) return []
          const answer = row.answers[index]
          const mark = (options: typeof after) => !options.length || (answer && options.includes(answer)) ? 1 : answer ? -0.25 : 0
          return [{ question: index + 1, before, after, delta: mark(after) - mark(before) }]
        }) : []
        return { candidate: row.candidate, shift: row.shift, sha: row.sha, raw: row.points / 4,
          correct: row.correct, wrong: row.wrong, blank: row.blank, normalised: row.normalised, rank: row.rank,
          differences, selected: key.kind === 'final' && row.rank <= key.vacancies }
      })
      await tx.execute(sql`UPDATE score_runs SET finished_at=now(),stats=${json(stats)}::jsonb
        WHERE exam=${exam} AND version=${rev}`)
      await enqueue(tx, snapshotTopic, { exam, version: rev, trace: job.trace, kind: key.kind,
        stats: { ...stats, vacancies: key.vacancies }, reason: key.reason, entries })
    })
    // Die once per revision after the mark commits; the redelivered job must not count it twice.
    if (crash) {
      console.warn('score worker killed after committing a mark', { trace: job.trace, candidate })
      process.kill(process.pid, 'SIGKILL')
    }
  }, { concurrency: 5, stalledInterval: 1000, lockDuration: 5000, maxStalledCount: 2 })
}
