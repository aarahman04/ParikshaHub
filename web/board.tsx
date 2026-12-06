import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, ArrowUpRight, BadgeCheck, BellRing, Building2, Compass, CalendarClock, Check, ClipboardList, FileScan, LayoutDashboard, LogOut,
  MapPin, RefreshCw, ScanLine, Send, Ticket, Undo2, UserX, UsersRound, Wallet } from 'lucide-react'
import { Brand, Bubbles, Message, SheetArt, Skeleton, Status, Toast, centreName, dateTime, demoToken, number, pools,
  request, transition } from './shared'
import type { Activity } from './shared'

const sections = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, desc: 'You are the exam board. Work through the six stages below in order. Every page tells you what to do there.' },
  { id: 'applications', label: 'Applications', icon: UsersRound, desc: 'Follow submissions and fee payments, then close intake.' },
  { id: 'allocation', label: 'Seat allocation', icon: MapPin, desc: 'Freeze a roster that respects district preferences and accessibility needs.' },
  { id: 'cards', label: 'Admit cards', icon: Ticket, desc: 'Follow PDF generation for every allocated candidate.' },
  { id: 'scans', label: 'Answer sheets', icon: ScanLine, desc: 'Accept scanned sheets and resolve the ones the reader could not mark.' },
  { id: 'scoring', label: 'Keys and scoring', icon: ClipboardList, desc: 'Publish answer keys, decide objections and rescore every shift.' },
  { id: 'publication', label: 'Publication', icon: BadgeCheck, desc: 'Schedule result revisions and follow candidate notices.' },
] as const
type Section = typeof sections[number]['id']
type Seat = { id: string; shift: number | null; seat: number | null; centre: string | null; card: string | null }
type Application = { submitted: number; paid: number; waived: number; pending: number; lapsed: number; closed: boolean }
type Centre = { center: string; district: string; shift: number; capacity: number; seated: number; cancelled: string | null }
type Roster = { eligible: number; ready: number; queued: number; closed: boolean; runId: string | null; centres: Centre[]; candidates: Seat[] }
type Review = { candidate: string; sha: string; reason: string }
type Scans = { expected: number; accepted: number; review: number; queued: number; reviews: Review[]; locked: boolean
  absent: { candidate: string; reason: string }[]; missing: { candidate: string; shift: number }[] }
type Unpaid = { id: string; name: string | null; submittedAt: string }
type Delivery = { revision: number; releasedAt: string; selected: unknown[] }
type Score = { version: number; kind: string; reason: string; finishedAt: string | null; expectedCount: number; scored: number }
type Objection = { id: string; question: number; reason: string; state: string }
type Scoring = { runs: Score[]; objections: Objection[] }
type Publication = { version: number; kind: string; releaseAt: string | null; published: boolean; selected: number; reached: number }
type Releases = { now: string; publications: Publication[] }
type Data = { intake?: Application; roster?: Roster; scans?: Scans; scoring?: Scoring; release?: Releases
  unpaid?: Unpaid[]; inbox?: Delivery[]; department?: { online: boolean } }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const cycleLabel = (name: string) => name === 'demo' ? 'Recruitment Examination' : centreName(name)
const itemLabel = (state: string) => state.replaceAll('-', ' ').replace(/^\w/, c => c.toUpperCase())
const sectionIndex = (id: Section) => sections.findIndex(item => item.id === id)

export function Board() {
  const [section, setSection] = useState<Section>('overview')
  const [cycle, setCycle] = useState(sessionStorage.getItem('pariksha-cycle') ?? 'demo')
  const [entry, setEntry] = useState(cycle)
  const [token, setToken] = useState(sessionStorage.getItem('pariksha-board') ?? '')
  const [signIn, setSignIn] = useState('')
  const [data, setData] = useState<Data>({})
  const [status, setStatus] = useState<Activity>({})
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
      request(`results/${base}/publications`, { token }), request(`intake/${base}/unpaid`, { token }),
      request(`department/${cycle}/inbox`, { token }), request(`department/${cycle}/availability`, { token }),
    ])
    if (current !== generation.current) return
    const [intake, roster, scans, scoring, release, unpaid, inbox, department] = result.map(item => item.status === 'fulfilled' ? item.value : undefined)
    setData({ intake, roster, scans, scoring, release, unpaid, inbox, department })
    setOffline(result.every(item => item.status === 'rejected') ? 'The board could not load. Check your access code or wait for the services to start.' :
      result.some(item => item.status === 'rejected') ? 'Some services are unavailable. Records from the others are shown below.' : '')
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
  const { intake, roster, scans, scoring, release, unpaid, inbox, department } = data
  const latest = scoring?.runs[0]
  const published = release?.publications.find(item => item.published)
  const base = `cycles/${cycle}`
  const current = sections.find(item => item.id === section)!
  const [reason, setReason] = useState('')
  const [vacancies, setVacancies] = useState(3)
  const [reviewText, setReviewText] = useState('')
  const [reviewReason, setReviewReason] = useState('')
  const [absenceReason, setAbsenceReason] = useState('Did not attend the examination')
  const [cancelCentre, setCancelCentre] = useState('')
  const [cancelReason, setCancelReason] = useState('')
  const [selection, setSelection] = useState<{ candidate: string; rank: number }[] | null>(null)
  const [spinning, setSpinning] = useState(false)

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
    if (next === section) return
    transition(() => setSection(next), sectionIndex(next) > sectionIndex(section) ? 'forward' : 'back')
    if (!status.pending) setStatus({})
    window.scrollTo({ top: 0 })
  }
  function switchCycle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    sessionStorage.setItem('pariksha-cycle', entry)
    transition(() => {
      setSelection(null)
      setReason('')
      setStatus({})
      setCycle(entry)
    }, 'swap')
  }
  function login(value: string) {
    sessionStorage.setItem('pariksha-board', value)
    transition(() => setToken(value), 'forward')
  }
  function logout() {
    sessionStorage.removeItem('pariksha-board')
    transition(() => { setToken(''); setSection('overview'); setStatus({}) }, 'back')
  }
  function draft() {
    void act('Preparing seat allocation…', 'Roster frozen. Admit cards are queued.', async () => {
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
  async function scanCandidate(seat: { candidate: string; shift: number }) {
    const image = await api('scan/fixture-sheet', 'POST', { candidate: seat.candidate, shift: seat.shift })
    const session = `scan/uploads/${cycle}/${seat.candidate}/${image.sha}`
    await api(session, 'PUT', { size: image.size })
    const raw = atob(image.data)
    const half = Math.floor(raw.length / 2)
    await api(`${session}/chunks/0`, 'PUT', { data: btoa(raw.slice(0, half)) })
    await api(`${session}/chunks/${half}`, 'PUT', { data: btoa(raw.slice(half)) })
    await api(`${session}/complete`, 'POST')
  }
  // Scoring can start once every roster seat has an accepted sheet or a recorded absence.
  const sheetsSettled = Boolean(scans?.expected && scans.accepted && !scans.missing.length)
  const activeName = published?.kind === 'final' ? 'Final results released' : latest?.kind === 'final' ?
    'Final key ready' : latest ? 'Provisional scoring' : roster?.runId ? 'Roster frozen' : 'Taking applications'
  const workflow = [
    { id: 'applications', label: 'Applications and fees', detail: `${intake?.paid ?? 0} paid, ${intake?.waived ?? 0} waived`, done: Boolean(intake?.closed), icon: Wallet },
    { id: 'allocation', label: 'Seat allocation', detail: roster?.runId ? 'Roster frozen across three shifts' : 'District preferences and accessibility', done: Boolean(roster?.runId), icon: MapPin },
    { id: 'cards', label: 'Admit cards', detail: `${roster?.ready ?? 0} of ${roster?.eligible ?? 0} PDFs ready`, done: Boolean(roster?.eligible && roster.ready === roster.eligible), icon: Ticket },
    { id: 'scans', label: 'Answer sheets', detail: `${scans?.accepted ?? 0} accepted, ${scans?.absent.length ?? 0} absent, ${scans?.review ?? 0} in review`, done: sheetsSettled, icon: FileScan },
    { id: 'scoring', label: 'Keys and scoring', detail: latest ? `${itemLabel(latest.kind)} key, version ${latest.version}` : 'Provisional key and objections', done: Boolean(latest?.kind === 'final' && latest.finishedAt), icon: ClipboardList },
    { id: 'publication', label: 'Results and notices', detail: published ? `${itemLabel(published.kind)} revision ${published.version} released` : 'Waiting for a scheduled revision', done: published?.kind === 'final', icon: BellRing },
  ] as const
  const firstOpen = workflow.findIndex(step => !step.done)
  const label = (id: Section) => sections.find(item => item.id === id)!.label
  const released = release?.publications.filter(item => item.published) ?? []
  const unreleased = release?.publications.find(item => !item.published)
  // One plain instruction per page, worked out from where the cycle stands.
  const guide: { text: string; go?: Section } = (() => {
    switch (section) {
      case 'applications':
        if (intake?.closed) return { text: 'Applications are closed. Next, assign seats.', go: 'allocation' }
        if (!intake?.submitted) return { text: 'No one has applied to this exam yet. Open the candidate portal, choose New application, and apply as one or more people. They then appear here.' }
        if (intake.pending) return { text: `${intake.pending} applicant${intake.pending === 1 ? ' has' : 's have'} not paid. Wait for them, approve a fee waiver below, or press Close intake at fee cutoff to stop taking applications now.` }
        return { text: 'Everyone has paid. When you want to stop taking applications, press Close intake.' }
      case 'allocation':
        if (!intake?.closed) return { text: 'Close applications first. Seats are assigned once the list of candidates is final.', go: 'applications' }
        if (!roster?.runId) return { text: 'Press Freeze roster and issue cards. Every candidate gets a seat, by district choice and in the order they applied.' }
        return { text: 'Seats are assigned and admit cards are being made. You can still cancel a centre below until answer sheets arrive. Next, check the admit cards.', go: 'cards' }
      case 'cards':
        if (!roster?.runId) return { text: 'Assign seats first. Each seat gets an admit card.', go: 'allocation' }
        if (roster.ready < roster.eligible) return { text: 'Admit cards are being generated. This takes a few seconds; the count below updates by itself.' }
        return { text: 'Every admit card is ready. Next, collect the answer sheets after the exam.', go: 'scans' }
      case 'scans':
        if (!scans?.expected) return { text: 'Assign seats first. Sheets can only be accepted for candidates on the frozen roster.', go: 'allocation' }
        if (sheetsSettled) return { text: 'Every candidate has a sheet or is recorded absent. Next, publish the answer key.', go: 'scoring' }
        if (scans.review) return { text: 'Some sheets could not be read. Type in the marks or dismiss them in the review queue below.' }
        return { text: 'If anyone missed the exam, press Record absent next to them. Then press Upload demo sheets to scan everyone else’s answers.' }
      case 'scoring':
        if (!sheetsSettled) return { text: 'Finish the answer sheets first.', go: 'scans' }
        if (!latest) return { text: 'Type a reason and press Publish provisional key. Every sheet is then marked.' }
        if (!latest.finishedAt) return { text: 'Marking is running. The count updates by itself.' }
        if (unreleased) return { text: 'Marking is finished. Release this result to candidates on the Publication page.', go: 'publication' }
        if (latest.kind === 'provisional') return { text: 'Candidates have their provisional scores. Decide any objections below, then type a reason and press Publish revised key to fix the final key.' }
        return { text: 'The final key is marked and released. See the results on the Publication page.', go: 'publication' }
      case 'publication':
        if (!release?.publications.length) return { text: 'Nothing to publish yet. Mark the sheets first.', go: 'scoring' }
        if (unreleased) return { text: `Revision ${unreleased.version} is ready. Press Release now (demo) to show it to candidates, or pick a release minute and press Schedule.` }
        if (released.some(item => item.kind === 'final')) return { text: 'The final result is out. Candidates see it in the portal, and the selection list goes to the departments below.' }
        return { text: 'The provisional result is out. Go back to Keys and scoring to publish the final key.', go: 'scoring' }
      default: return { text: '' }
    }
  })()
  const disabled = Boolean(status.pending)
  const toast = <Toast activity={status} onClose={() => setStatus({})}/>

  if (!token) return <div className="public-shell">
    <header className="public-header"><Brand/><a className="button ghost" href="/candidate">Candidate portal <ArrowUpRight size={16}/></a></header>
    <main className="sign-in stage">
      <section className="welcome"><div className="welcome-copy"><p className="kicker">Board workspace</p>
        <h1>Run the exam cycle</h1><p>Intake, seating, answer sheets, scoring and publication for the Saptagiri recruitment examination, in one place.</p>
        <p>New here? <a href="/tour">Take the guided run</a> first.</p></div>
        <SheetArt title="Answer sheet, shift 2"/></section>
      <section className="auth-panel"><h2>Sign in</h2><p>Use the access code issued to board staff.</p>
        <form onSubmit={event => { event.preventDefault(); login(signIn) }}>
          <label>Board access code<input type="password" value={signIn} onChange={event => setSignIn(event.target.value)} required autoComplete="current-password"/></label>
          <button className="button primary">Sign in</button>
        </form>
        <div className="or"><span>or</span></div>
        <button className="button secondary wide" onClick={() => login(demoToken)}>Open the local demo</button>
      </section></main>
  </div>

  return <div className="layout">
    <aside className="sidebar"><Brand/>
      <nav aria-label="Board workspace">{sections.map((item, index) => <button key={item.id} onClick={() => change(item.id)}
        className={section === item.id ? 'nav-button active' : 'nav-button'} aria-current={section === item.id ? 'page' : undefined}>
        {section === item.id && <span className="nav-ink" aria-hidden="true"/>}
        <item.icon size={17}/><span>{item.label}</span>
        {index > 0 && <i className={`nav-dot${workflow[index - 1]?.done ? ' done' : ''}`} aria-hidden="true"/>}</button>)}</nav>
      <div className="sidebar-bottom">
        <a href="/tour">Guided run <ArrowUpRight size={15}/></a>
        <a href={`/candidate?cycle=${encodeURIComponent(cycle)}`}>Candidate portal <ArrowUpRight size={15}/></a>
        <div className="operator"><div className="operator-avatar">SB</div><span><b>Board operator</b><small>Local demo workspace</small></span>
          <button onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={16}/></button></div>
      </div>
    </aside>
    <div className="workspace"><header className="topbar">
      <div className="breadcrumbs"><span>{cycleLabel(cycle)}</span><span className="slash">/</span><strong>{current.label}</strong></div>
      <form className="cycle-picker" onSubmit={switchCycle}><label htmlFor="cycle">Exam cycle</label>
        <input id="cycle" value={entry} onChange={event => setEntry(event.target.value)} pattern="[a-z][a-z0-9\-]{1,39}" required/>
        <button className="button secondary small" disabled={entry === cycle}>Open</button></form>
      <button className={`icon-button${spinning ? ' spinning' : ''}`} aria-label="Refresh workspace" title="Refresh workspace"
        onClick={() => { setSpinning(true); void refresh().finally(() => setTimeout(() => setSpinning(false), 400)) }}><RefreshCw size={17}/></button>
    </header>
    <main className="content stage" key={section + cycle}>
      <div className="page-heading"><div><h1>{section === 'overview' ? cycleLabel(cycle) : current.label}</h1><p>{current.desc}</p></div>
        {section === 'overview' && <Status tone={published?.kind === 'final' ? 'good' : 'warn'}>{activeName}</Status>}</div>
      <Message error={offline}/>
      {section !== 'overview' && guide.text && !loading && <div className="direction" role="note"><Compass size={20}/>
        <div><b>What to do here</b><p>{guide.text}</p></div>
        {guide.go && <button className="button secondary small" onClick={() => change(guide.go!)}>Go to {label(guide.go).toLowerCase()} <ArrowRight size={15}/></button>}</div>}
      {loading ? <><div className="metrics">{[0, 1, 2, 3].map(i => <div className="metric" key={i}><Skeleton rows={2}/></div>)}</div>
        <section className="panel"><Skeleton rows={5}/></section></> : <>
      {section === 'overview' && <>
        <section className="cycle-sheet">
          <div className="cycle-sheet-head"><div><h2>Cycle progress</h2>
            <p>{firstOpen < 0 ? 'Every stage is complete.' : `Next: ${workflow[firstOpen].label.toLowerCase()}.`}</p></div>
            {firstOpen >= 0 && <button className="button primary" onClick={() => change(workflow[firstOpen].id)}>Open {workflow[firstOpen].label.toLowerCase()}</button>}</div>
          <Bubbles steps={workflow.map((step, index) => ({ label: step.label, detail: step.detail, done: step.done, current: index === firstOpen }))}
            onPick={index => change(workflow[index].id)}/>
        </section>
        <div className="metrics">
          <Metric icon={<UsersRound/>} name="Applications" value={intake?.submitted} foot={`${intake?.pending ?? 0} awaiting payment`}/>
          <Metric icon={<Ticket/>} name="Admit cards ready" value={roster?.ready} foot={`${roster?.queued ?? 0} queued`}/>
          <Metric icon={<ScanLine/>} name="Sheets accepted" value={scans?.accepted} foot={`${scans?.review ?? 0} in review`}/>
          <Metric icon={<BadgeCheck/>} name="Results scored" value={latest?.scored} foot={latest ? `Against key version ${latest.version}` : 'Waiting for scoring'}/>
        </div>
        <section className="panel tasks"><div className="panel-head"><div><h2>Stages</h2><p>Open a stage to review it or take the next action.</p></div></div>
          {workflow.map(step => <button onClick={() => change(step.id)} className="task-row" key={step.id}>
            <span className="row-icon"><step.icon size={18}/></span><span className="task-name"><b>{step.label}</b><small>{step.detail}</small></span>
            <Status tone={step.done ? 'good' : 'neutral'}>{step.done ? 'Complete' : 'Open'}</Status></button>)}
        </section>
      </>}
      {section === 'applications' && <>
        <div className="metrics"><Metric icon={<UsersRound/>} name="Submitted" value={intake?.submitted} foot="Applications received"/>
          <Metric icon={<Wallet/>} name="Paid" value={intake?.paid} foot="₹500 examination fee"/>
          <Metric icon={<Check/>} name="Waived" value={intake?.waived} foot="Board-approved exemptions"/>
          <Metric icon={<CalendarClock/>} name="Pending" value={intake?.pending} foot="Payment still due"/></div>
        <Pane title="Intake" desc="Closing intake is the fee cutoff. Applications still unpaid at that moment lapse and are not seated."
          aside={<Status tone={intake?.closed ? 'good' : 'warn'}>{intake?.closed ? 'Closed' : 'Accepting applications'}</Status>}>
          <div className="inline-actions">
          {intake?.pending && !intake.closed ? <button className="button primary" disabled={disabled || !(intake.paid + intake.waived)}
            onClick={() => {
              if (!confirm(`Close intake now? ${intake.pending} unpaid application${intake.pending === 1 ? '' : 's'} will lapse and cannot be paid afterwards.`)) return
              void act('Checking late payments and closing intake…', 'Intake closed. Unpaid applications lapsed.',
                () => api(`intake/${base}/close`, 'POST', { lapseUnpaid: true }))
            }}>Close intake at fee cutoff</button> :
          <button className="button primary" disabled={disabled || intake?.closed || !intake?.submitted}
            onClick={() => void act('Closing intake…', 'Intake closed.', () => api(`intake/${base}/close`, 'POST'))}>Close intake</button>}
          <a className="button secondary" href={`/candidate?cycle=${encodeURIComponent(cycle)}`}>Open candidate portal <ArrowUpRight size={16}/></a></div>
          {Boolean(intake?.pending) && !intake?.closed && <p className="hint">{intake?.pending} application{intake?.pending === 1 ? ' is' : 's are'} still waiting for payment. Approve a waiver below, or close at the fee cutoff to lapse them.</p>}
          {Boolean(intake?.lapsed) && <p className="hint">{intake?.lapsed} application{intake?.lapsed === 1 ? '' : 's'} lapsed unpaid at the cutoff.</p>}
        </Pane>
        <Pane title="Fee waivers" desc="Approve a full waiver for an eligible candidate who applied in the portal. They keep the access code they were given.">
          {unpaid?.length ? <div className="table-scroll"><table><thead><tr><th>Candidate</th><th>Applied</th><th>Application</th><th/></tr></thead>
            <tbody>{unpaid.map(item => <tr key={item.id}><td>{item.name ?? 'Unnamed applicant'}</td><td>{dateTime(item.submittedAt)}</td>
              <td className="mono">{item.id.slice(0, 8)}</td>
              <td><button className="button secondary small" disabled={disabled} onClick={() => void act('Recording waiver…',
                `Fee waived for ${item.name ?? 'the applicant'}.`, () => api(`intake/applications/${item.id}/waiver`, 'POST'))}>Approve waiver</button></td></tr>)}
            </tbody></table></div> : <Empty>{intake?.closed ? 'Intake is closed.' : 'No application is waiting for payment.'}</Empty>}
        </Pane>
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'allocation' && <>
        <Pane title="Seat inventory" desc="Three district centres, one shift each. Every shift has regular, ground-floor, scribe and combined seats."
          aside={<Status tone={roster?.runId ? 'good' : 'neutral'}>{roster?.runId ? 'Roster frozen' : 'Draft'}</Status>}>
          <div className="seat-grid">{pools.filter(item => item.capabilities === 0).map(item => <article className="centre" key={item.id}>
            <header><b>{centreName(item.center)}</b><span>Shift {item.shift}</span></header>
            <SeatBar label="Regular" total={36}/><SeatBar label="Ground floor" total={12}/><SeatBar label="Scribe" total={12}/><SeatBar label="Both" total={12}/>
          </article>)}</div>
          <div className="inline-actions"><button className="button primary" disabled={disabled || Boolean(roster?.runId) || !intake?.submitted || Boolean(intake?.pending)}
            onClick={draft}><MapPin size={16}/> Freeze roster and issue cards</button></div>
        </Pane>
        {roster?.runId && <Pane title="Centres" desc="Cancelling a centre reseats its candidates in compatible free seats elsewhere and issues them new admit cards. Their old QR codes stop working.">
          <div className="table-scroll"><table><thead><tr><th>Centre</th><th>Shift</th><th>Seated</th><th>Status</th></tr></thead>
            <tbody>{roster.centres.map(item => <tr key={item.center}><td>{centreName(item.center)}</td><td>{item.shift}</td>
              <td>{item.seated} of {item.capacity}</td>
              <td><Status tone={item.cancelled ? 'bad' : 'good'}>{item.cancelled ? `Cancelled: ${item.cancelled}` : 'Open'}</Status></td></tr>)}</tbody></table></div>
          {scans?.locked || scans?.accepted || scans?.review ? <p className="hint">Answer sheets have arrived, so centres can no longer be cancelled.</p> :
          <form className="action-form" onSubmit={event => {
            event.preventDefault()
            const name = centreName(cancelCentre)
            if (!confirm(`Cancel ${name}? Its candidates move to other centres and get new admit cards. This cannot be undone.`)) return
            void act('Reseating candidates…', `${name} cancelled. New admit cards are being issued.`,
              () => api(`exam/${base}/centres/${cancelCentre}/cancel`, 'POST', { reason: cancelReason }))
          }}><label>Centre<select required value={cancelCentre} onChange={event => setCancelCentre(event.target.value)}>
              <option value="">Choose a centre</option>
              {roster.centres.filter(item => !item.cancelled).map(item => <option key={item.center} value={item.center}>{centreName(item.center)}</option>)}</select></label>
            <label>Reason<input required minLength={5} maxLength={300} value={cancelReason} onChange={event => setCancelReason(event.target.value)} placeholder="For example, building unavailable"/></label>
            <button className="button secondary" disabled={disabled || !cancelCentre || cancelReason.trim().length < 5}><Building2 size={16}/> Cancel centre and reseat</button></form>}
        </Pane>}
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'cards' && <>
        <div className="metrics three"><Metric icon={<Ticket/>} name="Ready" value={roster?.ready} foot="Downloadable in the candidate portal"/>
          <Metric icon={<CalendarClock/>} name="Queued" value={roster?.queued} foot="Waiting for PDF generation"/>
          <Metric icon={<MapPin/>} name="Eligible" value={roster?.eligible} foot="Paid or fee waived"/></div>
        {Boolean(roster?.eligible) && <Progress value={roster?.ready ?? 0} total={roster?.eligible ?? 0} label="Admit cards generated"/>}
        <RosterTable seats={roster?.candidates ?? []}/>
      </>}
      {section === 'scans' && <>
        <Pane title="Scanning hub" desc="Sheets arrive in chunks, so an interrupted upload resumes where it stopped.">
          {Boolean(scans?.expected) && <Progress value={scans?.accepted ?? 0} total={(scans?.expected ?? 0) - (scans?.absent.length ?? 0)} label="Sheets accepted"/>}
          <div className="inline-actions"><button className="button primary" disabled={disabled || !scans?.missing.length}
            onClick={() => void act('Uploading generated sheets…', 'Scan jobs queued. The count updates as sheets are accepted.', async () => {
              for (const seat of scans?.missing ?? []) await scanCandidate(seat)
            })}><ScanLine size={17}/> Upload demo sheets</button>
            {!scans?.expected && <span className="hint">Sheets can be uploaded once the roster is frozen.</span>}</div>
        </Pane>
        {Boolean(scans?.expected) && <Pane title="Attendance" desc="Record a candidate who did not sit the exam. Scoring then proceeds without their sheet. Attendance locks when the first answer key is published."
          aside={scans?.absent.length ? <Status tone="neutral">{scans.absent.length} absent</Status> : undefined}>
          {scans?.locked ? null : <label>Reason recorded with an absence<input value={absenceReason} onChange={event => setAbsenceReason(event.target.value)}/></label>}
          <div className="table-scroll"><table><thead><tr><th>Candidate</th><th>Shift</th><th>Status</th><th/></tr></thead><tbody>
            {scans?.absent.map(item => <tr key={item.candidate}><td className="mono">{item.candidate}</td><td>—</td>
              <td><Status tone="neutral">Absent: {item.reason}</Status></td>
              <td>{!scans.locked && <button className="button ghost small" disabled={disabled} onClick={() => void act('Removing absence…', 'Absence removed.',
                () => api(`scan/${base}/absences/${item.candidate}`, 'DELETE'))}><Undo2 size={15}/> Remove</button>}</td></tr>)}
            {scans?.missing.slice(0, 50).map(item => <tr key={item.candidate}><td className="mono">{item.candidate}</td><td>{item.shift}</td>
              <td><Status tone="warn">No accepted sheet</Status></td>
              <td><button className="button secondary small" disabled={disabled || absenceReason.trim().length < 5} onClick={() => void act('Recording absence…',
                'Absence recorded.', () => api(`scan/${base}/absences/${item.candidate}`, 'PUT', { reason: absenceReason }))}><UserX size={15}/> Record absent</button></td></tr>)}
            {!scans?.absent.length && !scans?.missing.length && <tr><td colSpan={4} className="empty-cell">Every candidate has an accepted sheet.</td></tr>}
          </tbody></table></div>
        </Pane>}
        <Pane title="Review queue" desc="Enter the operator’s transcription for unclear marks, or dismiss a duplicate or corrupt upload."
          aside={scans?.reviews.length ? <Status tone="warn">{scans.reviews.length} waiting</Status> : undefined}>
          {scans?.reviews.length ? scans.reviews.map(item => <div className="review" key={item.sha + item.candidate}><p><b>{item.reason}</b></p>
            <p className="mono">{item.candidate}</p><label>Reason for the decision<input value={reviewReason} onChange={event => setReviewReason(event.target.value)} placeholder="At least five characters"/></label>
            <label>Transcription<input value={reviewText} onChange={event => setReviewText(event.target.value.toUpperCase())} placeholder="150 marks, A to D, with - for a blank" className="mono"/>
              <small className="counter">{reviewText.length} / 150</small></label>
            <div className="inline-actions">{[true, false].map(accept => <button key={String(accept)} className={accept ? 'button primary' : 'button secondary'}
              disabled={disabled || reviewReason.trim().length < 5 || (accept && !/^[A-D-]{150}$/.test(reviewText))}
              onClick={() => void act('Saving review…', 'Review saved.', () => api(`scan/uploads/${cycle}/${item.candidate}/${item.sha}/review`,
                'POST', { reason: reviewReason, answers: accept ? [...reviewText].map(value => value === '-' ? null : value) : undefined }))}>
              {accept ? 'Accept transcription' : 'Dismiss upload'}</button>)}</div></div>) : <Empty>No sheets are waiting for review.</Empty>}
        </Pane>
      </>}
      {section === 'scoring' && <>
        <Pane title="Answer key revisions" desc="Each new key rescores every accepted sheet across all shifts.">
          {scoring?.runs.length ? <ol className="timeline">{scoring.runs.map(run => <li key={run.version}>
            <span className={`bubble small${run.finishedAt ? ' filled' : ''}`} aria-hidden="true"><span>{run.version}</span></span>
            <div><b>Version {run.version}, {itemLabel(run.kind).toLowerCase()} key</b><p>{run.reason}</p></div>
            <Status tone={run.finishedAt ? 'good' : 'warn'}>{run.finishedAt ? `${run.scored} scored` : `${run.scored} of ${run.expectedCount}`}</Status>
          </li>)}</ol> : <Empty>No answer key yet. Publish the provisional key once every candidate has an accepted sheet or is recorded absent.</Empty>}
          <form className="action-form" onSubmit={event => {
            event.preventDefault()
            void act('Queuing the scoring run…', 'Key saved. Rescoring runs in the background.',
              () => api(`scan/${base}/keys`, 'PUT', { version: (latest?.version ?? 0) + 1,
                kind: latest ? 'final' : 'provisional', reason, vacancies }))
          }}><label>Reason for this revision<input required minLength={5} maxLength={300} value={reason} onChange={event => setReason(event.target.value)}
            placeholder={latest ? 'What changed in the key' : 'Why this key is being published'}/></label>
            <label>Vacancies<input required type="number" min={1} max={3200} value={vacancies} onChange={event => setVacancies(Number(event.target.value))}/></label>
            <button className="button primary" disabled={disabled || !sheetsSettled || Boolean(latest && !latest.finishedAt)}>
              {latest ? 'Publish revised key' : 'Publish provisional key'}</button></form>
        </Pane>
        <Pane title="Objections" desc="Upholding an objection refunds the candidate’s ₹100 fee.">
          {scoring?.objections.length ? scoring.objections.map(item => <div className="objection" key={item.id}>
            <div><b>Question {item.question}</b><p>{item.reason}</p></div>
            <div className="inline-actions"><Status tone={item.state === 'upheld' ? 'good' : item.state === 'rejected' ? 'bad' : 'neutral'}>{itemLabel(item.state)}</Status>
            {item.state === 'filed' && [true, false].map(uphold => <button key={String(uphold)} className={uphold ? 'button primary small' : 'button secondary small'}
              disabled={disabled} onClick={() => void act('Saving decision…', uphold ? 'Objection upheld. Refund requested.' : 'Objection rejected.',
                () => api(`scan/objections/${item.id}/decision`, 'POST', { uphold }))}>{uphold ? 'Uphold and refund' : 'Reject'}</button>)}</div>
          </div>) : <Empty>No objections filed.</Empty>}
        </Pane>
      </>}
      {section === 'publication' && <>
        <Pane title="Publication schedule" desc="Candidates see a revision from its scheduled minute onward."
          aside={release?.now ? <span className="hint">Demo clock {dateTime(release.now)}</span> : undefined}>
          {!release?.publications.length && <Empty>Finish scoring to make a revision available.</Empty>}
          {release?.publications.map(item => <div className="publication" key={item.version}>
            <div className="publication-head"><div><b>{itemLabel(item.kind)} revision {item.version}</b>
              <p>{item.releaseAt ? dateTime(item.releaseAt) : 'No release time chosen'}</p></div>
              <Status tone={item.published ? 'good' : 'warn'}>{item.published ? 'Released' : item.releaseAt ? 'Scheduled' : 'Ready to schedule'}</Status></div>
            {!item.releaseAt && <form className="inline-actions" onSubmit={event => {
              event.preventDefault()
              const minute = new FormData(event.currentTarget).get('releaseMinute')
              void act('Scheduling publication…', 'Publication scheduled.',
                () => api(`results/${base}/publications/${item.version}`, 'PUT', { releaseAt: new Date(`${minute}:00+05:30`).toISOString() }))
            }}><label>Release minute (IST)<input required name="releaseMinute" type="datetime-local"/></label>
              <button className="button primary" disabled={disabled}><CalendarClock size={16}/> Schedule</button>
              <button type="button" className="button secondary" disabled={disabled} onClick={() => void act('Releasing on the demo clock…',
                'Result revision released.', async () => {
                  // The demo clock keeps running, so read it now rather than from the last poll.
                  const { now } = await api(`results/${base}/publications`)
                  const minute = (Math.floor(new Date(now).getTime() / 60000) + 1) * 60000
                  const releaseAt = new Date(minute).toISOString()
                  await api(`results/${base}/publications/${item.version}`, 'PUT', { releaseAt })
                  await api(`results/${base}/clock`, 'PUT', { value: releaseAt })
                })}>Release now (demo)</button></form>}
            {item.releaseAt && !item.published && <button className="button secondary" disabled={disabled}
              onClick={() => void act('Advancing the demo clock…', 'Result revision released.',
                () => api(`results/${base}/clock`, 'PUT', { value: item.releaseAt }))}>Advance demo clock to release</button>}
            {item.kind === 'final' && item.published && <p className="release-count"><Send size={15}/> {item.reached} {item.reached === 1 ? 'candidate' : 'candidates'} reached, {item.selected} selected</p>}
          </div>)}
        </Pane>
        <Pane title="Department deliveries" desc="Each released final revision is sent, signed, to the recruiting departments. Deliveries retry until the department acknowledges them."
          aside={department && <Status tone={department.online ? 'good' : 'bad'}>{department.online ? 'Department online' : 'Department offline'}</Status>}>
          {release?.publications.filter(item => item.kind === 'final' && item.published).length ?
            <div className="table-scroll"><table><thead><tr><th>Revision</th><th>Released</th><th>Selected</th><th>Delivery</th></tr></thead>
              <tbody>{release.publications.filter(item => item.kind === 'final' && item.published).map(item => {
                const delivered = inbox?.find(entry => entry.revision === item.version)
                return <tr key={item.version}><td>{item.version}</td><td>{item.releaseAt ? dateTime(item.releaseAt) : '—'}</td><td>{item.selected}</td>
                  <td><Status tone={delivered ? 'good' : 'warn'}>{delivered ? 'Acknowledged' : 'Waiting, retrying'}</Status></td></tr>
              })}</tbody></table></div> : <Empty>Nothing has been sent yet. A delivery starts when a final revision is released.</Empty>}
          {department && <div className="inline-actions"><button className="button secondary small" disabled={disabled}
            onClick={() => void act(department.online ? 'Taking the department offline…' : 'Bringing the department back…',
              department.online ? 'Department offline. New deliveries will wait and retry.' : 'Department online. Waiting deliveries will be acknowledged.',
              () => api(`department/${cycle}/availability`, 'PUT', { online: !department.online }))}>
            {department.online ? 'Simulate department outage' : 'End department outage'}</button></div>}
        </Pane>
        <Pane title="Selections" desc="Successful candidates from the latest released final revision.">
          <button className="button secondary" disabled={disabled} onClick={() => void act('Loading selections…', 'Selection list loaded.',
            async () => setSelection(await api(`results/${base}/selections`)))}>Load selection list</button>
          {selection && (selection.length ? <div className="table-scroll reveal"><table><thead><tr><th>Rank</th><th>Candidate</th></tr></thead>
            <tbody>{selection.map(item => <tr key={item.candidate}><td>{item.rank}</td><td className="mono">{item.candidate}</td></tr>)}</tbody></table></div> :
            <Empty>No final selections have been released.</Empty>)}
        </Pane>
      </>}
      </>}
    </main></div>
    {toast}
  </div>
}

function Metric({ icon, name, value, foot }: { icon: ReactNode; name: string; value?: number; foot: string }) {
  return <article className="metric"><div className="metric-top"><span>{name}</span><span className="metric-icon">{icon}</span></div>
    <strong>{value === undefined ? '—' : number(value)}</strong><small>{foot}</small></article>
}
function Pane({ title, desc, aside, children }: { title: string; desc?: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="panel"><div className="panel-head"><div><h2>{title}</h2>{desc && <p>{desc}</p>}</div>{aside}</div>
    <div className="panel-body">{children}</div></section>
}
function Empty({ children }: { children: ReactNode }) { return <p className="empty">{children}</p> }
function Progress({ value, total, label }: { value: number; total: number; label: string }) {
  const percent = total ? Math.round(value / total * 100) : 0
  return <div className="progress"><div className="progress-label"><span>{label}</span><b>{value} of {total}</b></div>
    <div className="progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${percent}%` }}/></div></div>
}
function SeatBar({ label, total }: { label: string; total: number }) {
  return <div className="seat-bar"><span>{label}</span><span className="seat-dots" aria-hidden="true">{Array.from({ length: total / 6 }, (_, i) => <i key={i}/>)}</span><b>{total}</b></div>
}
function RosterTable({ seats }: { seats: Seat[] }) {
  return <Pane title="Candidate roster" desc="Up to 100 eligible candidates for this cycle." aside={seats.length ? <span className="hint">{seats.length} shown</span> : undefined}>
    <div className="table-scroll"><table><thead><tr><th>Candidate</th><th>Centre</th><th>Shift</th><th>Seat</th><th>Admit card</th></tr></thead>
      <tbody>{seats.length ? seats.map(item => <tr key={item.id}><td className="mono">{item.id}</td>
        <td>{centreName(item.centre)}</td><td>{item.shift ?? '—'}</td><td>{item.seat ?? '—'}</td>
        <td><Status tone={item.card === 'ready' ? 'good' : item.card ? 'warn' : 'neutral'}>{item.card ? itemLabel(item.card) : 'Awaiting allocation'}</Status></td></tr>) :
        <tr><td colSpan={5} className="empty-cell">No eligible candidates yet. Candidates appear once their fee is paid or waived.</td></tr>}</tbody></table></div>
  </Pane>
}
