import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Plus, RotateCcw, ScanLine, Trash2, UserX } from 'lucide-react'
import { Status, dateTime, request } from './shared'

type Api = (path: string, method?: string, body?: object) => Promise<any>
type Act = (pending: string, success: string, task: () => Promise<unknown>) => Promise<void>
export type Upload = { candidate: string; sha: string; size: number; state: string; reason: string | null; shift: number; received: number; scored: boolean }
type Papers = Record<'1' | '2' | '3', string[][]>
const options = ['A', 'B', 'C', 'D'] as const
/** The sample key the scoring service starts from: question i of shift s is option (i + s - 1) mod 4. */
export const sampleKey = (shift: number) => Array.from({ length: 150 }, (_, i) => [options[(i + shift - 1) % 4]])
const samplePapers = (): Papers => ({ '1': sampleKey(1), '2': sampleKey(2), '3': sampleKey(3) })

/** Marks for a sheet: the first `correct` questions match the key, the next `wrong` do not, the rest are blank. */
export function marksFor(shift: number, correct: number, wrong: number, key?: Papers) {
  const table = key?.[String(shift) as '1'] ?? sampleKey(shift)
  return table.map((accepted, i) => {
    const right = accepted[0] ?? 'A'
    if (i < correct) return right
    if (i < correct + wrong) return options[(options.indexOf(right as typeof options[number]) + 1) % 4]
    return '-'
  }).join('')
}

type Seat = { candidate: string; shift: number }
export function SheetDesk({ cycle, api, act, disabled, names, missing, uploads, absent, locked, absenceReason, paperKey, onScanned }: {
  cycle: string; api: Api; act: Act; disabled: boolean; names: Map<string, string>; missing: Seat[]; uploads: Upload[]
  absent: { candidate: string; reason: string }[]; locked: boolean; absenceReason: string; paperKey?: Papers
  onScanned: (candidate: string, marks: string) => void
}) {
  const images = useRef(new Map<string, string>())
  const [open, setOpen] = useState<string>()
  const [correct, setCorrect] = useState(120)
  const [wrong, setWrong] = useState(20)
  const [marks, setMarks] = useState('')
  const [smudged, setSmudged] = useState(false)
  const [drop, setDrop] = useState(false)
  const [last, setLast] = useState<Record<string, string>>({})
  const name = (id: string) => names.get(id) ?? `Candidate ${id.slice(0, 8)}`

  async function send(path: string, data: string, stopHalfway: boolean) {
    const status = await api(path) as { chunks: { offset: number }[] }
    const raw = atob(data)
    const half = Math.floor(raw.length / 2)
    for (const [start, end] of [[0, half], [half, raw.length]]) {
      if (status.chunks.some(chunk => chunk.offset === start)) continue
      if (stopHalfway && start > 0) return 'interrupted'
      await api(`${path}/chunks/${start}`, 'PUT', { data: btoa(raw.slice(start, end)) })
    }
    return (await api(`${path}/complete`, 'POST')).state as string
  }
  async function scan(seat: Seat, value: string, unreadable: boolean, interrupt: boolean) {
    if (!/^[A-D-]{150}$/.test(value)) throw new Error('The sheet needs exactly 150 marks: A, B, C or D, or - for a blank.')
    const image = await api('scan/fixture-sheet', 'POST', { candidate: seat.candidate, shift: seat.shift, unreadable,
      answers: [...value].map(item => item === '-' ? null : item) })
    images.current.set(`${seat.candidate}/${image.sha}`, image.data)
    const path = `scan/uploads/${cycle}/${seat.candidate}/${image.sha}`
    const created = await api(path, 'PUT', { size: image.size }) as { state: string }
    const state = await send(path, image.data, interrupt)
    setLast(current => ({ ...current, [seat.candidate]: value }))
    onScanned(seat.candidate, value)
    return created.state === 'uploading' ? state : `already ${created.state}`
  }
  function startEditing(seat: Seat) {
    setOpen(seat.candidate); setSmudged(false); setDrop(false)
    setMarks(last[seat.candidate] ?? marksFor(seat.shift, correct, wrong, paperKey))
  }

  const people = new Map<string, Seat>()
  for (const seat of missing) people.set(seat.candidate, seat)
  for (const item of uploads) people.set(item.candidate, { candidate: item.candidate, shift: item.shift })
  const absentIds = new Set(absent.map(item => item.candidate))
  const rows = [...people.values()].filter(seat => !absentIds.has(seat.candidate))
    .sort((a, b) => name(a.candidate).localeCompare(name(b.candidate)))

  return <div className="sheet-desk">
    {rows.length === 0 && absent.length === 0 && <p className="empty">Nobody is on the frozen roster yet.</p>}
    {rows.map(seat => {
      const mine = uploads.filter(item => item.candidate === seat.candidate)
      const scored = mine.find(item => item.scored)
      const partial = mine.find(item => item.state === 'uploading')
      const review = mine.find(item => item.state === 'review')
      return <article className={`sheet-row${open === seat.candidate ? ' open' : ''}`} key={seat.candidate}>
        <div className="sheet-row-head">
          <div><b>{name(seat.candidate)}</b><small>Shift {seat.shift}</small></div>
          <div className="sheet-state">{scored ? <Status tone="good">Sheet scored</Status> : review ? <Status tone="warn">Needs review</Status> :
            partial ? <Status tone="warn">Upload stopped at {partial.received} of {partial.size} bytes</Status> :
              mine.some(item => item.state === 'queued') ? <Status tone="neutral">Reading sheet…</Status> : <Status tone="neutral">No sheet</Status>}
            {mine.length > 1 && <small>{mine.length} uploads, {mine.filter(item => item.scored).length} scored</small>}</div>
          <div className="inline-actions">
            {partial && <button className="button primary small" disabled={disabled} onClick={() => void act('Resuming from the bytes already received…',
              'Upload resumed and completed.', async () => {
                const data = images.current.get(`${seat.candidate}/${partial.sha}`)
                if (!data) throw new Error('This browser no longer holds the sheet image. Fill in the sheet again.')
                await send(`scan/uploads/${cycle}/${seat.candidate}/${partial.sha}`, data, false)
              })}><RotateCcw size={15}/> Resume upload</button>}
            {scored && last[seat.candidate] && <button className="button secondary small" disabled={disabled} onClick={() => void act('Sending the same sheet again…',
              'The hub recognised the repeat. Still one scored sheet.', () => scan(seat, last[seat.candidate], false, false))}>Send same sheet again</button>}
            {!scored && !locked && <button className="button ghost small" disabled={disabled || absenceReason.trim().length < 5} onClick={() => void act('Recording absence…',
              `${name(seat.candidate)} recorded absent.`, () => api(`scan/cycles/${cycle}/absences/${seat.candidate}`, 'PUT', { reason: absenceReason }))}><UserX size={15}/> Absent</button>}
            <button className="button secondary small" onClick={() => open === seat.candidate ? setOpen(undefined) : startEditing(seat)}>
              {open === seat.candidate ? 'Close' : scored ? 'Upload a different sheet' : 'Fill in sheet'}</button>
          </div>
        </div>
        {open === seat.candidate && <form className="sheet-editor" onSubmit={event => {
          event.preventDefault()
          void act(drop ? 'Uploading; the connection will drop halfway…' : 'Scanning and uploading…',
            drop ? 'The connection dropped halfway. Press Resume upload to send the rest.' : 'Sheet uploaded. The reader marks it in a moment.',
            async () => { await scan(seat, marks, smudged, drop); setOpen(undefined) })
        }}>
          <p>Mark this candidate’s answers. Quick fill counts against the {paperKey ? 'latest published' : 'sample'} key for shift {seat.shift}.</p>
          <div className="quick-fill">
            <label>Right<input type="number" min={0} max={150} value={correct} onChange={event => setCorrect(Number(event.target.value))}/></label>
            <label>Wrong<input type="number" min={0} max={150} value={wrong} onChange={event => setWrong(Number(event.target.value))}/></label>
            <span className="hint">Blank: {Math.max(0, 150 - correct - wrong)}</span>
            <button type="button" className="button secondary small" disabled={correct + wrong > 150}
              onClick={() => setMarks(marksFor(seat.shift, correct, wrong, paperKey))}>Fill the sheet</button>
          </div>
          <label>The 150 marks on the sheet, in order (A to D, - for a blank)
            <textarea className="mono marks" rows={3} value={marks} onChange={event => setMarks(event.target.value.toUpperCase().replace(/[^A-D-]/g, ''))}/>
            <small className="counter">{marks.length} / 150</small></label>
          <label className="checkbox"><input type="checkbox" checked={smudged} onChange={event => setSmudged(event.target.checked)}/>
            Question 1 has two bubbles filled, so the reader sends the sheet to review</label>
          <label className="checkbox"><input type="checkbox" checked={drop} onChange={event => setDrop(event.target.checked)}/>
            The connection drops halfway through the upload</label>
          <div className="inline-actions"><button className="button primary" disabled={disabled || marks.length !== 150}><ScanLine size={16}/> Scan and upload</button></div>
        </form>}
      </article>
    })}
    {absent.map(item => <article className="sheet-row" key={item.candidate}><div className="sheet-row-head">
      <div><b>{name(item.candidate)}</b><small>{item.reason}</small></div><div className="sheet-state"><Status tone="neutral">Absent</Status></div>
      <div className="inline-actions">{!locked && <button className="button ghost small" disabled={disabled} onClick={() => void act('Removing absence…', 'Absence removed.',
        () => api(`scan/cycles/${cycle}/absences/${item.candidate}`, 'DELETE'))}><RotateCcw size={15}/> Undo absence</button>}</div></div></article>)}
  </div>
}

type Change = { question: number; shift: '0' | '1' | '2' | '3'; accepted: string[] }
export function KeyEditor({ papers, first, disabled, ready, onPublish }: {
  papers?: Papers; first: boolean; disabled: boolean; ready: boolean
  onPublish: (papers: Papers, reason: string, vacancies: number) => void
}) {
  const [changes, setChanges] = useState<Change[]>([])
  const [question, setQuestion] = useState(1)
  const [shift, setShift] = useState<Change['shift']>('0')
  const [accepted, setAccepted] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [vacancies, setVacancies] = useState(3)
  const base = papers ?? samplePapers()
  const shifts = (value: Change['shift']) => value === '0' ? ['1', '2', '3'] as const : [value] as const
  const now = (q: number, s: Change['shift']) => shifts(s).map(item => `shift ${item}: ${base[item][q - 1]?.join(' or ') || 'dropped'}`).join(', ')
  function build() {
    const next = structuredClone(base)
    for (const change of changes) for (const item of shifts(change.shift)) next[item][change.question - 1] = [...change.accepted].sort()
    return next
  }
  return <div className="key-editor">
    <p>{first ? 'The provisional key starts from the sample key. Change any question before publishing it.' :
      'The revised key starts from the key now in force. Change answers, accept more than one, or drop a question.'}</p>
    <div className="key-add">
      <label>Question<input type="number" min={1} max={150} value={question} onChange={event => setQuestion(Math.min(150, Math.max(1, Number(event.target.value))))}/></label>
      <label>Shift<select value={shift} onChange={event => setShift(event.target.value as Change['shift'])}>
        <option value="0">All shifts</option><option value="1">Shift 1</option><option value="2">Shift 2</option><option value="3">Shift 3</option></select></label>
      <fieldset><legend>Accepted answers</legend><div className="choice-row">{options.map(option => <label className="checkbox" key={option}>
        <input type="checkbox" checked={accepted.includes(option)} onChange={event =>
          setAccepted(current => event.target.checked ? [...current, option] : current.filter(item => item !== option))}/>{option}</label>)}</div></fieldset>
      <button type="button" className="button secondary small" onClick={() => {
        setChanges(current => [...current.filter(item => !(item.question === question && item.shift === shift)), { question, shift, accepted }])
        setAccepted([])
      }}><Plus size={15}/> {accepted.length ? 'Add change' : 'Drop this question'}</button>
      <small className="hint">Now: {now(question, shift)}</small>
    </div>
    {changes.length > 0 && <div className="table-scroll"><table><thead><tr><th>Question</th><th>Shift</th><th>Key now</th><th>Change to</th><th/></tr></thead>
      <tbody>{changes.map((item, index) => <tr key={`${item.question}-${item.shift}`}><td>{item.question}</td><td>{item.shift === '0' ? 'All' : item.shift}</td>
        <td>{now(item.question, item.shift)}</td><td>{item.accepted.length ? item.accepted.join(' or ') : 'Dropped (counts as right for everyone)'}</td>
        <td><button className="button ghost small" aria-label="Remove change" onClick={() => setChanges(current => current.filter((_, i) => i !== index))}><Trash2 size={15}/></button></td></tr>)}</tbody></table></div>}
    <form className="action-form" onSubmit={event => { event.preventDefault(); onPublish(build(), reason, vacancies) }}>
      <label>Reason for this key<input required minLength={5} maxLength={300} value={reason} onChange={event => setReason(event.target.value)}
        placeholder={first ? 'For example, provisional key after the exam' : 'For example, objections on questions 2 and 4 upheld'}/></label>
      <label>Vacancies<input required type="number" min={1} max={3200} value={vacancies} onChange={event => setVacancies(Number(event.target.value))}/></label>
      <button className="button primary" data-next="publish-key" disabled={disabled || !ready}>{first ? 'Publish provisional key' : 'Publish revised key'}{changes.length ? ` (${changes.length} change${changes.length === 1 ? '' : 's'})` : ''}</button>
    </form>
  </div>
}

type Job = { id: string; state: string; attempts: number; stalled: number; trace: string | null; exam: string | null; failedReason: string | null; queuedAt: string; finishedAt: string | null }
type Topic = { topic: string; counts: Record<string, number>; jobs: Job[] }
const topicLabel: Record<string, string> = {
  'candidate-eligible-v1': 'Fee confirmed, candidate eligible', 'allocation-requested-v1': 'Seat allocation draft',
  'intake-closed-v1': 'Intake closed', 'card-requested-v1': 'Admit card PDF', 'roster-frozen-v1': 'Roster sent to the scan hub',
  'roster-amended-v1': 'Roster amended after a centre cancellation', 'sheet-uploaded-v1': 'Answer sheet read',
  'score-requested-v1': 'Scoring run', 'snapshot-ready-v1': 'Result snapshot stored', 'notification-requested-v1': 'SMS and WhatsApp notice',
  'department-selection-v1': 'Signed selection list to the department', 'objection-refund-v1': 'Objection fee refund',
}
export function JobsView({ token, cycle }: { token: string; cycle: string }) {
  const [topics, setTopics] = useState<Topic[]>()
  const [error, setError] = useState('')
  const [onlyCycle, setOnlyCycle] = useState(false)
  useEffect(() => {
    let live = true
    const read = () => request('results/jobs', { token }).then(value => { if (live) { setTopics(value.topics); setError('') } })
      .catch(reason => live && setError(reason instanceof Error ? reason.message : 'Jobs are unavailable.'))
    void read()
    const timer = setInterval(read, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [token])
  const jobs = (topics ?? []).flatMap(topic => topic.jobs.map(job => ({ ...job, topic: topic.topic })))
    .filter(job => !onlyCycle || job.exam === cycle || !job.exam)
    .sort((a, b) => (b.finishedAt ?? b.queuedAt).localeCompare(a.finishedAt ?? a.queuedAt)).slice(0, 60)
  return <>
    <section className="panel"><div className="panel-head"><div><h2>Queues</h2><p>Each stage hands work to the next through a queue. A failed job is retried; the count here is the live state in Redis.</p></div></div>
      <div className="panel-body">{error && <p className="hint">{error}</p>}
        <div className="table-scroll"><table><thead><tr><th>Job</th><th>Waiting</th><th>Running</th><th>Retrying later</th><th>Failed for good</th><th>Finished</th></tr></thead>
          <tbody>{topics?.map(topic => <tr key={topic.topic}><td><b>{topicLabel[topic.topic] ?? topic.topic}</b><small className="mono block">{topic.topic}</small></td>
            <td>{(topic.counts.waiting ?? 0) + (topic.counts.prioritized ?? 0)}</td><td>{topic.counts.active ?? 0}</td><td>{topic.counts.delayed ?? 0}</td>
            <td>{topic.counts.failed ? <Status tone="bad">{topic.counts.failed}</Status> : 0}</td><td>{topic.counts.completed ?? 0}</td></tr>)}</tbody></table></div></div></section>
    <section className="panel"><div className="panel-head"><div><h2>Recent jobs</h2><p>A job that threw an error and was retried shows more than one attempt. A job whose worker was killed is marked Recovered. Match the trace with <code>docker compose logs</code>.</p></div>
      <label className="checkbox"><input type="checkbox" checked={onlyCycle} onChange={event => setOnlyCycle(event.target.checked)}/> Only {cycle}</label></div>
      <div className="panel-body"><div className="table-scroll"><table><thead><tr><th>When</th><th>Job</th><th>State</th><th>Attempts</th><th>Trace</th></tr></thead>
        <tbody>{jobs.map(job => <tr key={job.topic + job.id}><td>{dateTime(job.finishedAt ?? job.queuedAt)}</td><td>{topicLabel[job.topic] ?? job.topic}{job.exam && <small className="block">{job.exam}</small>}</td>
          <td><Status tone={job.state === 'completed' ? 'good' : job.state === 'failed' ? 'bad' : 'warn'}>{job.state}</Status>
            {job.stalled > 0 && <small className="block">Recovered: its worker died mid-job {job.stalled === 1 ? 'once' : `${job.stalled} times`}</small>}
            {job.failedReason && <small className="block">{job.failedReason}</small>}</td>
          <td>{job.attempts}</td><td className="mono">{job.trace?.slice(0, 13) ?? '—'}</td></tr>)}
          {!jobs.length && <tr><td colSpan={5} className="empty-cell">No jobs yet.</td></tr>}</tbody></table></div></div></section>
    <section className="panel"><div className="panel-head"><div><h2>Break something</h2><p>Run these in a terminal in the project folder, then watch the queues above recover.</p></div></div>
      <div className="panel-body break-list">
        <Recipe title="Admit cards while the worker is down">Run <code>docker compose stop card-worker</code>, then freeze a roster. The cards stay Queued and the Admit card PDF queue shows them waiting. Run <code>docker compose start card-worker</code>: every card becomes Ready, once each.</Recipe>
        <Recipe title="Kill the worker in the middle of a job">A PDF takes milliseconds, too fast to kill by hand. Scenario 4 kills the worker right after it writes one PDF: <code>docker compose run --rm checks node dist/test/scenario-runner.js 4 kill-1</code>. Then look here for the admit-card job marked Recovered.</Recipe>
        <Recipe title="Stop scoring during a rescore">Publish a revised key, run <code>docker compose stop score-worker</code>, wait, then <code>docker compose start score-worker</code>. The run finishes once and the candidate sees one new revision.</Recipe>
        <Recipe title="Department outage">On Publication, press Simulate department outage before releasing the final result. The selection list job keeps retrying until you end the outage.</Recipe>
        <Recipe title="Repeat a fault exactly">The scenario runner seeds known data and injects the fault: <code>docker compose run --rm checks node dist/test/scenario-runner.js 4 my-seed</code>.</Recipe>
      </div></section>
  </>
}
function Recipe({ title, children }: { title: string; children: ReactNode }) {
  return <div className="recipe"><b>{title}</b><p>{children}</p></div>
}

export type Rank = { candidate: string; version: number; kind: string; shift: number; raw: number; normalised: number; rank: number
  correct: number; wrong: number; blank: number; selected: boolean }
export function Ranking({ rows, names }: { rows: Rank[]; names: Map<string, string> }) {
  if (!rows.length) return <p className="empty">No marks yet. Publish a key to score the sheets.</p>
  return <div className="table-scroll"><table><thead><tr><th>Rank</th><th>Candidate</th><th>Shift</th><th>Right</th><th>Wrong</th><th>Blank</th><th>Raw</th><th>Normalised</th><th>{rows[0].kind === 'final' ? 'Selected' : ''}</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.candidate}><td>{row.rank}</td><td>{names.get(row.candidate) ?? row.candidate.slice(0, 8)}</td><td>{row.shift}</td>
      <td>{row.correct}</td><td>{row.wrong}</td><td>{row.blank}</td><td>{row.raw.toFixed(2)}</td><td>{row.normalised.toFixed(2)}</td>
      <td>{row.kind === 'final' ? (row.selected ? <Status tone="good">Selected</Status> : 'No') : ''}</td></tr>)}</tbody></table>
    {new Set(rows.map(row => row.shift)).size > 1 && rows.length < 30 &&
      <p className="hint">These people sat different shifts, so the ranking uses normalised marks: each shift is rescaled to the same average and spread. With only a few people per shift, the top person of every shift lands on the same mark, and the order can look unrelated to raw marks. Put everyone in one district to see raw marks decide the ranking.</p>}
    <p className="hint">Version {rows[0].version}, {rows[0].kind} key. Right +1, wrong −0.25, blank 0. A dropped question counts as right for everyone. Normalised marks put the three shifts on one scale.</p></div>
}

/** One sheet in the review queue, with its own form state and the scanned image beside it. */
export function ReviewRow({ cycle, token, item, name, scanned, disabled, onDecide }: {
  cycle: string; token: string; item: { candidate: string; sha: string; reason: string }; name: string; scanned?: string; disabled: boolean
  onDecide: (reason: string, answers?: (string | null)[]) => void
}) {
  const [reason, setReason] = useState('')
  const [text, setText] = useState('')
  const [image, setImage] = useState<string | null>()
  useEffect(() => {
    let url = ''
    fetch(`/api/scan/uploads/${cycle}/${item.candidate}/${item.sha}/image`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => response.ok ? response.blob() : undefined)
      .then(blob => { if (blob?.size) { url = URL.createObjectURL(blob); setImage(url) } else setImage(null) }).catch(() => setImage(null))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [cycle, item.candidate, item.sha, token])
  return <div className="review">
    <figure className="scan-preview">{image ? <img src={image} alt={`Scanned answer sheet of ${name}`} onError={() => setImage(null)}/> :
      <figcaption>{image === null ? 'No readable image was received for this upload.' : 'Loading the scan…'}</figcaption>}</figure>
    <div className="review-form"><p><b>{item.reason}</b></p><p>{name}</p>
      {scanned && <button className="button ghost small" onClick={() => setText(scanned)}>Copy the marks entered for this sheet</button>}
      <label>Reason for the decision<input value={reason} onChange={event => setReason(event.target.value)} placeholder="At least five characters"/></label>
      <label>Transcription<input value={text} onChange={event => setText(event.target.value.toUpperCase().replace(/[^A-D-]/g, ''))} maxLength={150}
        placeholder="150 marks, A to D, with - for a blank" className="mono"/><small className="counter">{text.length} / 150</small></label>
      <div className="inline-actions">{[true, false].map(accept => <button key={String(accept)} className={accept ? 'button primary' : 'button secondary'}
        disabled={disabled || reason.trim().length < 5 || (accept && !/^[A-D-]{150}$/.test(text))}
        onClick={() => onDecide(reason, accept ? [...text].map(value => value === '-' ? null : value) : undefined)}>
        {accept ? 'Accept transcription' : 'Dismiss upload'}</button>)}</div></div>
  </div>
}
