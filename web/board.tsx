import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, ArrowUpRight, BadgeCheck, BellRing, BookOpen, CalendarClock, Check, ChevronRight, ClipboardList,
  FileScan, FileText, LayoutDashboard, MapPin, RefreshCw, ScanLine, Send, Ticket, UsersRound, Wallet } from 'lucide-react'
import { Brand, Message, Status, centreName, dateTime, demoToken, number, pools, request } from './shared'

const sections = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, desc: 'Track this exam cycle from intake to publication.' },
  { id: 'applications', label: 'Applications', icon: UsersRound, desc: 'Track applications and reconcile the examination fee.' },
  { id: 'allocation', label: 'Seat allocation', icon: MapPin, desc: 'Freeze a deterministic roster that fits your available seats.' },
  { id: 'cards', label: 'Admit cards', icon: Ticket, desc: 'Track PDF generation and check whether an issued card is current.' },
  { id: 'scans', label: 'Sheet intake', icon: ScanLine, desc: 'Accept resumable scan uploads and resolve exceptions.' },
  { id: 'scoring', label: 'Keys & scoring', icon: ClipboardList, desc: 'Manage answer keys, objections and scoring across all shifts.' },
  { id: 'publication', label: 'Publication', icon: BadgeCheck, desc: 'Schedule results and follow selection and notification delivery.' },
] as const
type Section = typeof sections[number]['id']
type Seat = { id: string; shift: number | null; seat: number | null; centre: string | null; card: string | null }
type Application = { submitted: number; paid: number; waived: number; pending: number; closed: boolean }
type Roster = { eligible: number; ready: number; queued: number; closed: boolean; runId: string | null; candidates: Seat[] }
type Review = { candidate: string; sha: string; reason: string }
type Scans = { expected: number; accepted: number; review: number; queued: number; reviews: Review[] }
type Score = { version: number; kind: string; reason: string; finishedAt: string | null; expectedCount: number; scored: number }
type Objection = { id: string; question: number; reason: string; state: string }
type Scoring = { runs: Score[]; objections: Objection[] }
type Publication = { version: number; kind: string; releaseAt: string | null; published: boolean; selected: number; reached: number }
type Releases = { now: string; publications: Publication[] }
type Data = { intake?: Application; roster?: Roster; scans?: Scans; scoring?: Scoring; release?: Releases }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const cycleLabel = (name: string) => name === 'demo' ? 'Recruitment Examination' : centreName(name)
const itemLabel = (state: string) => state.replaceAll('-', ' ').replace(/^\w/, c => c.toUpperCase())

export function Board() {
  const [section, setSection] = useState<Section>('overview')
  const [cycle, setCycle] = useState(sessionStorage.getItem('pariksha-cycle') ?? 'demo')
  const [entry, setEntry] = useState(cycle)
  const [token, setToken] = useState(sessionStorage.getItem('pariksha-board') ?? '')
  const [signIn, setSignIn] = useState('')
  const [data, setData] = useState<Data>({})
  const [status, setStatus] = useState<{ error?: string; pending?: string; text?: string }>({})
  const [loading, setLoading] = useState(false)
  const [offline, setOffline] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    if (!token) return
    const current = ++generation.current
    const base = `cycles/${cycle}`
    const result = await Promise.allSettled([
      request(`intake/${base}/applications`, { token }), request(`exam/${base}/roster`, { token }),
      request(`scan/${base}/scans`, { token }), request(`scan/${base}/scoring`, { token }),
      request(`results/${base}/publications`, { token }),
    ])
    if (current !== generation.current) return
    const [intake, roster, scans, scoring, release] = result.map(item => item.status === 'fulfilled' ? item.value : undefined)
    setData({ intake, roster, scans, scoring, release })
    setOffline(result.every(item => item.status === 'rejected') ? 'The board could not load. Check your access code or wait for the services to start.' :
      result.some(item => item.status === 'rejected') ? 'Some services are unavailable. Available records are shown below.' : '')
    setLoading(false)
  }, [cycle, token])
  useEffect(() => {
    if (!token) return
    setData({})
    setLoading(true)
    void refresh()
    const timer = setInterval(() => void refresh(), 3000)
    return () => { clearInterval(timer); generation.current++ }
  }, [refresh, token])

  const api = (path: string, method = 'GET', body?: object) => request(path, { method, body, token })
  const { intake, roster, scans, scoring, release } = data
  const latest = scoring?.runs[0]
  const published = release?.publications.find(item => item.published)
  const base = `cycles/${cycle}`
  const current = sections.find(item => item.id === section)!
  const [reason, setReason] = useState('')
  const [vacancies, setVacancies] = useState(3)
  const [releaseInput, setReleaseInput] = useState('')
  const [reviewText, setReviewText] = useState('')
  const [reviewReason, setReviewReason] = useState('')
  const [selection, setSelection] = useState<{ candidate: string; rank: number }[] | null>(null)

  async function act(pending: string, success: string, task: () => Promise<unknown>) {
    setStatus({ pending })
    try {
      await task()
      setStatus({ text: success })
      await refresh()
    } catch (error) {
      setStatus({ error: error instanceof Error ? error.message : 'The action could not be completed.' })
    }
  }
  function change(next: Section) {
    setSection(next)
    setStatus({})
  }
  function switchCycle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    sessionStorage.setItem('pariksha-cycle', entry)
    setSelection(null)
    setReason('')
    setReleaseInput('')
    setStatus({})
    setCycle(entry)
  }
  function login(value: string) {
    sessionStorage.setItem('pariksha-board', value)
    setToken(value)
  }
  function draft() {
    void act('Preparing seat allocation…', 'Roster frozen. Admit cards have been queued.', async () => {
      if (!intake?.closed) await api(`intake/${base}/close`, 'POST')
      let currentRoster: Roster | undefined
      for (let i = 0; i < 35; i++) {
        const state = await api(`exam/${base}/roster`)
        if (state.closed && state.eligible === state.expected) { currentRoster = state; break }
        await wait(250)
      }
      if (!currentRoster) throw new Error('Eligibility is still syncing. Try again shortly.')
      const id = crypto.randomUUID()
      await api('exam/allocation-runs', 'POST', { id, exam: cycle, expectedCount: currentRoster.eligible, pools })
      for (let i = 0; i < 45; i++) {
        const run = await api(`exam/allocation-runs/${id}`)
        if (run.digest) {
          if (run.waitingCount) throw new Error(`${run.waitingCount} candidates need a compatible seat. Increase capacity through the allocation API.`)
          return api(`exam/allocation-runs/${id}/activate`, 'POST')
        }
        await wait(250)
      }
      throw new Error('The allocation worker is still preparing the draft.')
    })
  }
  async function scanCandidate(seat: Seat) {
    const image = await api('scan/fixture-sheet', 'POST', { candidate: seat.id, shift: seat.shift })
    const session = `scan/uploads/${cycle}/${seat.id}/${image.sha}`
    await api(session, 'PUT', { size: image.size })
    const raw = atob(image.data)
    const half = Math.floor(raw.length / 2)
    await api(`${session}/chunks/0`, 'PUT', { data: btoa(raw.slice(0, half)) })
    await api(`${session}/chunks/${half}`, 'PUT', { data: btoa(raw.slice(half)) })
    await api(`${session}/complete`, 'POST')
  }
  const activeName = published?.kind === 'final' ? 'Final results released' : latest?.kind === 'final' ?
    'Final key ready' : latest ? 'Provisional scoring' : roster?.runId ? 'Examination roster frozen' : 'Application intake'
  const workflow = [
    { id: 'applications', label: 'Applications & fees', detail: `${intake?.paid ?? 0} paid · ${intake?.waived ?? 0} waived`, done: intake?.closed, icon: Wallet },
    { id: 'allocation', label: 'Seat allocation', detail: roster?.runId ? 'Roster frozen across three shifts' : 'District preferences and accessibility', done: roster?.runId, icon: MapPin },
    { id: 'cards', label: 'Admit cards', detail: `${roster?.ready ?? 0} PDFs ready for download`, done: Boolean(roster?.eligible && roster.ready === roster.eligible), icon: Ticket },
    { id: 'scans', label: 'Answer sheets', detail: `${scans?.accepted ?? 0} accepted · ${scans?.review ?? 0} in review`, done: Boolean(scans?.expected && scans.accepted === scans.expected), icon: FileScan },
    { id: 'scoring', label: 'Keys & scoring', detail: latest ? `Version ${latest.version} · ${itemLabel(latest.kind)} key` : 'Provisional key and objections', done: latest?.kind === 'final' && latest.finishedAt, icon: ClipboardList },
    { id: 'publication', label: 'Results & notices', detail: published ? `${itemLabel(published.kind)} revision ${published.version} released` : 'Awaiting a scheduled revision', done: published?.kind === 'final', icon: BellRing },
  ] as const
  const disabled = Boolean(status.pending)

  if (!token) return <div className="public-shell">
    <header className="public-header"><Brand/><a className="button secondary" href="/candidate">Candidate portal <ArrowUpRight size={16}/></a></header>
    <main className="sign-in"><div className="welcome"><span className="eyebrow">Board workspace</span>
      <h1>Manage the exam cycle</h1><p>Run recruitment intake, seating, scoring and publication from one workspace.</p></div>
      <section className="panel auth-panel"><h2>Board sign-in</h2>
        <form onSubmit={event => { event.preventDefault(); login(signIn) }}>
          <label>Board access code<input type="password" value={signIn} onChange={event => setSignIn(event.target.value)} required/></label>
          <button className="button primary">Sign in <ArrowRight size={16}/></button>
        </form>
        <button className="button secondary" onClick={() => login(demoToken)}>Enter the local demo</button>
      </section></main>
  </div>

  return <div className="layout">
    <aside className="sidebar"><Brand/>
      <div className="nav-content"><span className="nav-label">Exam operations</span>
        <nav aria-label="Board workspace">{sections.map(item => <button key={item.id} onClick={() => change(item.id)}
          className={section === item.id ? 'nav-button active' : 'nav-button'} aria-current={section === item.id ? 'page' : undefined}>
          <item.icon size={17}/><span>{item.label}</span>{section === item.id && <ChevronRight size={15}/>}</button>)}</nav>
      </div>
      <div className="sidebar-bottom"><div className="seat-mark" aria-hidden="true"><i/><i/><i/><i/><i/><i/><i/><i/><i/></div>
        <a href="/candidate">Candidate portal <ArrowUpRight size={15}/></a>
        <div className="operator"><div className="operator-avatar">SB</div><span><b>Board operator</b><small>Local demo workspace</small></span>
        <button onClick={() => { sessionStorage.removeItem('pariksha-board'); setToken('') }} aria-label="Sign out">Exit</button></div>
      </div>
    </aside>
    <div className="workspace"><header className="topbar">
      <div className="breadcrumbs"><span>Board workspace</span><ChevronRight size={14}/><strong>{current.label}</strong></div>
      <form className="cycle-picker" onSubmit={switchCycle}><label htmlFor="cycle">Exam cycle</label>
        <input id="cycle" value={entry} onChange={event => setEntry(event.target.value)} pattern="[a-z][a-z0-9\\-]{1,39}" required/>
        <button className="button secondary small">Open</button></form>
      <button className="icon-button" aria-label="Refresh workspace" title="Refresh workspace" onClick={() => void refresh()}><RefreshCw size={17}/></button>
    </header>
    <main className="content"><div className="page-heading"><div><h1>{section === 'overview' ? 'Exam operations' : current.label}</h1>
      <p>{current.desc}</p></div><Status tone="good">Local environment</Status></div>
      {loading ? <Message pending="Loading the exam cycle…"/> : <Message {...status} error={status.error || offline}/>}
      {section === 'overview' && <>
        <section className="exam-hero">
          <div className="hero-copy"><span className="eyebrow">Saptagiri State Recruitment Board</span>
            <h2>{cycleLabel(cycle)}</h2><p>{roster?.runId ? 'The exam roster is frozen across three shifts.' : 'Applications are being collected for this exam cycle.'}</p>
            <button className="button light" onClick={() => change(latest ? 'scoring' : 'allocation')}>View current stage <ArrowRight size={16}/></button></div>
          <div className="hero-ticket"><span>Current stage</span><strong>{activeName}</strong>
            <div className="ticket-marks" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <i key={i}/>)}</div>
            <small>{published ? `Last release · ${dateTime(published.releaseAt!)}` : 'Publication pending'}</small></div>
        </section>
        <div className="metrics">
          <Metric icon={<UsersRound/>} name="Applications" value={intake?.submitted} foot={`${intake?.pending ?? 0} awaiting payment`}/>
          <Metric icon={<Ticket/>} name="Admit cards ready" value={roster?.ready} foot={`${roster?.queued ?? 0} queued`}/>
          <Metric icon={<ScanLine/>} name="Sheets accepted" value={scans?.accepted} foot={`${scans?.review ?? 0} in review`}/>
          <Metric icon={<BadgeCheck/>} name="Results scored" value={latest?.scored} foot={latest ? `Against key version ${latest.version}` : 'Waiting for scoring'}/>
        </div>
        <section className="panel workflow"><div className="panel-head"><div><h2>Exam workflow</h2><p>Open a stage to review its status or take action.</p></div><ListKey/></div>
          {workflow.map(step => <button onClick={() => change(step.id)} className="workflow-row" key={step.id}>
            <span className="row-icon"><step.icon size={18}/></span><span className="step-name">{step.label}</span>
            <span className="step-detail">{step.detail}</span>
            <Status tone={step.done ? 'good' : 'neutral'}>{step.done ? 'Complete' : 'Open'}</Status><ChevronRight size={16}/></button>)}
        </section>
      </>}
      {section === 'applications' && <>
        <div className="metrics"><Metric icon={<UsersRound/>} name="Submitted" value={intake?.submitted} foot="Applications received"/>
          <Metric icon={<Wallet/>} name="Paid" value={intake?.paid} foot="₹500 standard examination fee"/>
          <Metric icon={<Check/>} name="Waived" value={intake?.waived} foot="Board-approved exemptions"/>
          <Metric icon={<CalendarClock/>} name="Pending" value={intake?.pending} foot="Payment still due"/></div>
        <Pane title="Intake status" desc="Close applications once outstanding fees are settled.">
          <div className="inline-actions"><Status tone={intake?.closed ? 'good' : 'warn'}>{intake?.closed ? 'Closed' : 'Accepting applications'}</Status>
          <button className="button primary" disabled={disabled || intake?.closed || !intake?.submitted || Boolean(intake?.pending)}
            onClick={() => void act('Closing intake…', 'Application intake closed.', () => api(`intake/${base}/close`, 'POST'))}>Close intake</button>
          <a className="button secondary" href={`/candidate?cycle=${encodeURIComponent(cycle)}`}>Open candidate portal <ArrowUpRight size={16}/></a></div>
        </Pane>
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'allocation' && <>
        <Pane title="Seat inventory" desc="Three district centres. Each shift has regular, ground-floor, scribe and combined seat pools.">
          <div className="table-scroll"><table><thead><tr><th>Centre</th><th>Shift</th><th>Regular</th><th>Ground-floor</th><th>Scribe</th><th>Both</th></tr></thead>
          <tbody>{pools.filter(item => item.capabilities === 0).map(item => <tr key={item.id}><td><b>{centreName(item.center)}</b></td>
            <td>Shift {item.shift}</td><td>36</td><td>12</td><td>12</td><td>12</td></tr>)}</tbody></table></div>
          <div className="inline-actions"><button className="button primary" disabled={disabled || Boolean(roster?.runId) || !intake?.submitted || Boolean(intake?.pending)}
            onClick={draft}><MapPin size={16}/> Freeze roster and issue cards</button><Status tone={roster?.runId ? 'good' : 'neutral'}>{roster?.runId ? 'Roster frozen' : 'Draft stage'}</Status></div>
        </Pane>
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'cards' && <>
        <div className="metrics three"><Metric icon={<Ticket/>} name="Ready" value={roster?.ready} foot="Available in the candidate portal"/>
          <Metric icon={<CalendarClock/>} name="Queued" value={roster?.queued} foot="Waiting for PDF generation"/>
          <Metric icon={<MapPin/>} name="Eligible" value={roster?.eligible} foot="Paid or fee waived"/></div>
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'scans' && <>
        <Pane title="Scanning hub" desc={`${scans?.accepted ?? 0} of ${scans?.expected ?? 0} expected sheets accepted.`}>
          <button className="button primary" disabled={disabled || !scans?.expected || scans.accepted === scans.expected}
            onClick={() => void act('Uploading generated sheets…', 'Scan jobs queued. The count will update as sheets are accepted.', async () => {
              for (const seat of (roster?.candidates ?? []).filter(seat => seat.shift)) await scanCandidate(seat)
            })}><ScanLine size={17}/> Upload demo sheets</button>
        </Pane>
        <Pane title="Review queue" desc="Use the scanning operator’s transcription for ambiguous marks, or dismiss a duplicate or corrupt upload.">
          {scans?.reviews.length ? scans.reviews.map(item => <div className="review" key={item.sha + item.candidate}><p><b>{item.reason}</b></p>
            <p className="mono">{item.candidate}</p><label>Review reason<input value={reviewReason} onChange={event => setReviewReason(event.target.value)} placeholder="Reason for the decision"/></label>
            <label>Transcription<input value={reviewText} onChange={event => setReviewText(event.target.value)} placeholder="150 marks using A–D and - for blank"/></label>
            <div className="inline-actions">{[true, false].map(accept => <button key={String(accept)} className={accept ? 'button primary' : 'button secondary'}
              disabled={disabled || reviewReason.trim().length < 5 || (accept && !/^[A-D-]{150}$/.test(reviewText))}
              onClick={() => void act('Saving review…', 'Review recorded.', () => api(`scan/uploads/${cycle}/${item.candidate}/${item.sha}/review`,
                'POST', { reason: reviewReason, answers: accept ? [...reviewText].map(value => value === '-' ? null : value) : undefined }))}>
              {accept ? 'Accept transcription' : 'Dismiss upload'}</button>)}</div></div>) : <p className="empty">No sheets are waiting for review.</p>}
        </Pane>
      </>}
      {section === 'scoring' && <>
        <Pane title="Answer key revisions" desc="A new key produces a fresh scoring run for every accepted sheet.">
          <div className="table-scroll"><table><thead><tr><th>Version</th><th>Key</th><th>Reason</th><th>Scoring</th></tr></thead>
            <tbody>{scoring?.runs.length ? scoring.runs.map(run => <tr key={run.version}><td>Version {run.version}</td>
              <td>{itemLabel(run.kind)}</td><td>{run.reason}</td><td><Status tone={run.finishedAt ? 'good' : 'warn'}>{run.scored} / {run.expectedCount}</Status></td>
            </tr>) : <tr><td colSpan={4}>No answer key has been created.</td></tr>}</tbody></table></div>
          <form className="action-form" onSubmit={event => {
            event.preventDefault()
            void act('Queuing the scoring run…', 'Key saved. Rescoring is running in the background.',
              () => api(`scan/${base}/keys`, 'PUT', { version: (latest?.version ?? 0) + 1,
                kind: latest ? 'final' : 'provisional', reason, vacancies }))
          }}><label>Revision reason<input required minLength={5} maxLength={300} value={reason} onChange={event => setReason(event.target.value)}
            placeholder={latest ? 'Explain the answer key changes' : 'Explain the initial key'}/></label>
            <label>Vacancies<input required type="number" min={1} max={3200} value={vacancies} onChange={event => setVacancies(Number(event.target.value))}/></label>
            <button className="button primary" disabled={disabled || !scans?.expected || scans.expected !== scans.accepted || Boolean(latest && !latest.finishedAt)}>
              {latest ? 'Queue revised demo key' : 'Queue provisional key'}</button></form>
        </Pane>
        <Pane title="Answer key objections" desc="Upheld objections return the ₹100 fee to the candidate.">
          {scoring?.objections.length ? scoring.objections.map(item => <div className="objection" key={item.id}>
            <div><b>Question {item.question}</b><p>{item.reason}</p></div><Status>{itemLabel(item.state)}</Status>
            {item.state === 'filed' && <div className="inline-actions">{[true, false].map(uphold => <button key={String(uphold)} className="button secondary small"
              disabled={disabled} onClick={() => void act('Recording decision…', 'Decision recorded.',
                () => api(`scan/objections/${item.id}/decision`, 'POST', { uphold }))}>{uphold ? 'Uphold & refund' : 'Reject'}</button>)}</div>}
          </div>) : <p className="empty">No objections filed.</p>}
        </Pane>
      </>}
      {section === 'publication' && <>
        <Pane title="Publication schedule" desc="Candidates see a complete revision from its scheduled minute onward.">
          {!release?.publications.length && <p className="empty">Finish scoring to make a revision available.</p>}
          {release?.publications.map(item => <div className="publication" key={item.version}>
            <div className="publication-head"><div><b>{itemLabel(item.kind)} revision {item.version}</b>
              <p>{item.releaseAt ? dateTime(item.releaseAt) : 'No release time chosen'}</p></div>
              <Status tone={item.published ? 'good' : 'warn'}>{item.published ? 'Released' : item.releaseAt ? 'Scheduled' : 'Ready to schedule'}</Status></div>
            {!item.releaseAt && <form className="inline-actions" onSubmit={event => {
              event.preventDefault()
              void act('Scheduling publication…', 'Publication scheduled.',
                () => api(`results/${base}/publications/${item.version}`, 'PUT', { releaseAt: new Date(`${releaseInput}:00+05:30`).toISOString() }))
            }}><label>Release minute (IST)<input required type="datetime-local" onChange={event => setReleaseInput(event.target.value)}/></label>
              <button className="button primary" disabled={disabled}><CalendarClock size={16}/> Schedule</button>
              <button type="button" className="button secondary" disabled={disabled} onClick={() => void act('Publishing on the demo clock…',
                'Result revision released.', async () => {
                  const minute = (Math.floor(new Date(release.now).getTime() / 60000) + 1) * 60000
                  const releaseAt = new Date(minute).toISOString()
                  await api(`results/${base}/publications/${item.version}`, 'PUT', { releaseAt })
                  await api(`results/${base}/clock`, 'PUT', { value: releaseAt })
                })}>Release now (demo)</button></form>}
            {item.releaseAt && !item.published && <button className="button secondary" disabled={disabled}
              onClick={() => void act('Advancing the demo clock…', 'Result revision released.',
                () => api(`results/${base}/clock`, 'PUT', { value: item.releaseAt }))}>Advance demo clock</button>}
            {item.kind === 'final' && item.published && <p className="release-count"><Send size={15}/> {item.reached} candidates reached · {item.selected} selected</p>}
          </div>)}
        </Pane>
        <Pane title="Current selections" desc="The successful candidates from the latest released final revision.">
          <button className="button secondary" disabled={disabled} onClick={() => void act('Loading selections…', 'Selection list refreshed.',
            async () => setSelection(await api(`results/${base}/selections`)))}>Load selection list</button>
          {selection && (selection.length ? <table><thead><tr><th>Rank</th><th>Candidate</th></tr></thead>
            <tbody>{selection.map(item => <tr key={item.candidate}><td>{item.rank}</td><td className="mono">{item.candidate}</td></tr>)}</tbody></table> :
            <p className="empty">No final selections have been released.</p>)}
        </Pane>
      </>}
      <footer className="workspace-footer"><BookOpen size={15}/> ParikshaHub <span>·</span> Saptagiri State Recruitment Board</footer>
    </main></div>
  </div>
}

function ListKey() { return <span className="subtle"><CircleDot/> Cycle progress</span> }
function CircleDot() { return <i className="dot"/> }
function Metric({ icon, name, value, foot }: { icon: ReactNode; name: string; value?: number; foot: string }) {
  return <article className="metric"><div className="metric-top"><span>{name}</span><span className="metric-icon">{icon}</span></div>
    <strong>{value === undefined ? '—' : number(value)}</strong><small>{foot}</small></article>
}
function Pane({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return <section className="panel"><div className="panel-head"><div><h2>{title}</h2>{desc && <p>{desc}</p>}</div></div>
    <div className="panel-body">{children}</div></section>
}
function RosterTable({ seats }: { seats: Seat[] }) {
  return <Pane title="Candidate roster" desc="Up to 100 eligible candidates for this cycle.">
    <div className="table-scroll"><table><thead><tr><th>Candidate ID</th><th>Centre</th><th>Shift</th><th>Seat pool ordinal</th><th>Admit card</th></tr></thead>
      <tbody>{seats.length ? seats.map(item => <tr key={item.id}><td className="mono">{item.id}</td>
        <td>{centreName(item.centre)}</td><td>{item.shift ?? '—'}</td><td>{item.seat ?? '—'}</td>
        <td><Status tone={item.card === 'ready' ? 'good' : 'neutral'}>{item.card ? itemLabel(item.card) : 'Awaiting allocation'}</Status></td></tr>) :
        <tr><td colSpan={5}>No eligible candidates yet.</td></tr>}</tbody></table></div>
  </Pane>
}
