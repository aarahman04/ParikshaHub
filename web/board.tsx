import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Activity as ActivityIcon, ArrowRight, ArrowUpRight, BadgeCheck, BellRing, Building2, Compass, CalendarClock, Check, ClipboardList, FileScan, LayoutDashboard, LogOut,
  MapPin, Plus, RefreshCw, ScanLine, Send, Ticket, Undo2, UserX, UsersRound, Wallet } from 'lucide-react'
import { Brand, Bubbles, Message, SheetArt, Skeleton, Status, Toast, centreName, dateTime, demoToken, number, pools,
  request, transition } from './shared'
import type { Activity } from './shared'
import { JobsView, KeyEditor, Ranking, ReviewRow, SheetDesk } from './board-tools'
import type { Rank, Upload } from './board-tools'
import { apply, object, samples } from './demo'

const sections = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, desc: 'You are the exam board. Work through the six stages below in order. Every page tells you what to do there.' },
  { id: 'applications', label: 'Applications', icon: UsersRound, desc: 'Follow submissions and fee payments, then close intake.' },
  { id: 'allocation', label: 'Seat allocation', icon: MapPin, desc: 'Freeze a roster that respects district preferences and accessibility needs.' },
  { id: 'cards', label: 'Admit cards', icon: Ticket, desc: 'Follow PDF generation for every allocated candidate.' },
  { id: 'scans', label: 'Answer sheets', icon: ScanLine, desc: 'Accept scanned sheets and resolve the ones the reader could not mark.' },
  { id: 'scoring', label: 'Keys and scoring', icon: ClipboardList, desc: 'Publish answer keys, decide objections and rescore every shift.' },
  { id: 'publication', label: 'Publication', icon: BadgeCheck, desc: 'Schedule result revisions and follow candidate notices.' },
  { id: 'jobs', label: 'Jobs and failures', icon: ActivityIcon, desc: 'Every background job, whether it failed, and proof that it recovered.' },
] as const
type Section = typeof sections[number]['id']
type Seat = { id: string; name: string | null; shift: number | null; seat: string | null; centre: string | null; card: string | null }
type Application = { submitted: number; paid: number; waived: number; pending: number; lapsed: number; closed: boolean }
type Centre = { center: string; district: string; shift: number; capacity: number; seated: number; cancelled: string | null }
type Roster = { eligible: number; ready: number; queued: number; closed: boolean; runId: string | null; centres: Centre[]; candidates: Seat[] }
type Review = { candidate: string; sha: string; reason: string }
type Scans = { expected: number; accepted: number; review: number; queued: number; reviews: Review[]; locked: boolean
  absent: { candidate: string; reason: string }[]; missing: { candidate: string; shift: number }[]; uploads: Upload[] }
type Unpaid = { id: string; name: string | null; submittedAt: string }
type Delivery = { revision: number; releasedAt: string; selected: unknown[] }
type Score = { version: number; kind: string; reason: string; finishedAt: string | null; expectedCount: number; scored: number }
type Objection = { id: string; question: number; reason: string; state: string }
type Scoring = { runs: Score[]; objections: Objection[] }
type Publication = { version: number; kind: string; releaseAt: string | null; published: boolean; selected: number; reached: number }
type Releases = { now: string; publications: Publication[] }
type Data = { intake?: Application; roster?: Roster; scans?: Scans; scoring?: Scoring; release?: Releases
  unpaid?: Unpaid[]; inbox?: Delivery[]; department?: { online: boolean }; ranking?: Rank[]; key?: { papers: Record<'1' | '2' | '3', string[][]> } }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const cycleLabel = (name: string) => name === 'demo' ? 'Recruitment Examination' : centreName(name)
const itemLabel = (state: string) => state.replaceAll('-', ' ').replace(/^\w/, c => c.toUpperCase())
const sectionIndex = (id: Section) => sections.findIndex(item => item.id === id)

export function Board() {
  const [section, setSection] = useState<Section>(() => {
    const asked = new URLSearchParams(location.search).get('section')
    return sections.some(item => item.id === asked) ? asked as Section : 'overview'
  })
  const [cycle, setCycle] = useState(() => {
    const asked = new URLSearchParams(location.search).get('cycle')
    if (asked && /^[a-z][a-z0-9-]{1,39}$/.test(asked)) sessionStorage.setItem('pariksha-cycle', asked)
    return sessionStorage.getItem('pariksha-cycle') ?? 'demo'
  })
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
      request(`intake/${base}/applications`, { token }), request(`exam/${base}/roster?limit=1500`, { token }),
      request(`scan/${base}/scans`, { token }), request(`scan/${base}/scoring`, { token }),
      request(`results/${base}/publications`, { token }), request(`intake/${base}/unpaid`, { token }),
      request(`department/${cycle}/inbox`, { token }), request(`department/${cycle}/availability`, { token }),
      request(`results/${base}/ranking`, { token }), request(`scan/${base}/keys/latest`, { token }),
    ])
    if (current !== generation.current) return
    const [intake, roster, scans, scoring, release, unpaid, inbox, department, ranking, key] = result.map(item => item.status === 'fulfilled' ? item.value : undefined)
    setData({ intake, roster, scans, scoring, release, unpaid, inbox, department, ranking, key })
    // The key lookup answers 404 until a key exists, which is not an outage.
    const core = result.slice(0, 9)
    setOffline(core.every(item => item.status === 'rejected') ? 'The board could not load. Check your access code or wait for the services to start.' :
      core.some(item => item.status === 'rejected') ? 'Some services are unavailable. Records from the others are shown below.' : '')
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
  const { intake, roster, scans, scoring, release, unpaid, inbox, department, ranking, key } = data
  const names = new Map((roster?.candidates ?? []).map(item => [item.id, item.name ?? `Candidate ${item.id.slice(0, 8)}`]))
  const latest = scoring?.runs[0]
  const published = release?.publications.find(item => item.published)
  const base = `cycles/${cycle}`
  const current = sections.find(item => item.id === section)!
  const [scanned, setScanned] = useState<Record<string, string>>({})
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
    history.replaceState(null, '', `/board?cycle=${entry}`)
    transition(() => {
      setSelection(null)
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
  const guide: { text: string; go?: Section; next?: string } = (() => {
    switch (section) {
      case 'applications':
        if (intake?.closed) return { text: 'Applications are closed. Next, assign seats.', go: 'allocation' }
        if (!intake?.submitted) return { text: 'No one has applied yet. Press Add 8 sample applicants: eight people apply from the portal, most pay, one payment is still pending and one is unpaid. They appear below within seconds. You can also apply yourself in the candidate portal.', next: 'simulate' }
        if (intake.pending) return { text: `${intake.pending} applicant${intake.pending === 1 ? ' has' : 's have'} not paid. Approve a fee waiver for one of them in Fee waivers below if you like, then press Close intake at fee cutoff. Anyone still unpaid lapses.`, next: 'close' }
        return { text: 'Everyone has paid. Press Close intake to stop taking applications.', next: 'close' }
      case 'allocation':
        if (!intake?.closed) return { text: 'Close applications first. Seats are assigned once the list of candidates is final.', go: 'applications' }
        if (!roster?.runId) return { text: 'Press Freeze roster and issue cards. Every candidate gets a seat, by district choice and in the order they applied.', next: 'freeze' }
        return { text: 'Seats are assigned and admit cards are being made. You can still cancel a centre below until answer sheets arrive. Next, check the admit cards.', go: 'cards' }
      case 'cards':
        if (!roster?.runId) return { text: 'Assign seats first. Each seat gets an admit card.', go: 'allocation' }
        if (roster.ready < roster.eligible) return { text: 'Admit cards are being generated. This takes a few seconds; the count below updates by itself.' }
        return { text: 'Every admit card is ready. Next, collect the answer sheets after the exam.', go: 'scans' }
      case 'scans':
        if (!scans?.expected) return { text: 'Assign seats first. Sheets can only be accepted for candidates on the frozen roster.', go: 'allocation' }
        if (sheetsSettled) return { text: 'Every candidate has a sheet or is recorded absent. Next, publish the answer key.', go: 'scoring' }
        if (scans.review) return { text: 'Some sheets could not be read. Type in the marks or dismiss them in the review queue below.' }
        return { text: 'Every person needs a sheet or an absence. Quickest: press Fill everyone left with sample answers. Or, for one person, press Fill in sheet, choose how many they got right and wrong, and press Scan and upload.', next: 'fill-all' }
      case 'scoring':
        if (!sheetsSettled) return { text: 'Finish the answer sheets first.', go: 'scans' }
        if (!latest) return { text: 'Type a reason in the key below (for example: Provisional key after the exam) and press Publish provisional key. Every sheet is then marked and ranked.', next: 'publish-key' }
        if (!latest.finishedAt) return { text: 'Marking is running. The count updates by itself.' }
        if (unreleased) return { text: 'Marking is finished. Release this result to candidates on the Publication page.', go: 'publication' }
        if (latest.kind === 'provisional' && !scoring?.objections.length) return { text: 'Candidates can now object to answers. Press A candidate objects to question 4 below to file one, or object from the candidate portal.', next: 'object' }
        if (latest.kind === 'provisional' && scoring?.objections.some(item => item.state === 'filed')) return { text: 'Press Uphold and refund on the objection below. The candidate gets their ₹100 back.', next: 'decide' }
        if (latest.kind === 'provisional' && scoring?.objections.some(item => !['upheld', 'rejected'].includes(item.state))) return { text: 'The objection fee or refund is being processed. This takes a few seconds; the status below updates by itself.' }
        if (latest.kind === 'provisional') {
          const upheld = [...new Set(scoring?.objections.filter(item => item.state === 'upheld').map(item => item.question))]
          return { text: upheld.length ? `You upheld question ${upheld.join(', ')}. In the key below, set Question to ${upheld[0]} and press Drop this question (or tick two answers and press Add change). Then type a reason and press Publish revised key.`
            : 'No objection was upheld. Type a reason in the key below and press Publish revised key to make the key final.', next: 'publish-key' }
        }
        return { text: 'The final key is marked and released. See the results on the Publication page.', go: 'publication' }
      case 'jobs': return { text: 'Watch this page while you break a worker. Counts change live; a job that recovered shows more than one attempt.' }
      case 'publication':
        if (!release?.publications.length) return { text: 'Nothing to publish yet. Mark the sheets first.', go: 'scoring' }
        if (unreleased) return { text: `Revision ${unreleased.version} is ready. Press Release now (demo) to show it to candidates, or pick a release minute and press Schedule.`, next: 'release' }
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
        <p>Use this side as exam staff. Apply as candidates in the <a href="/candidate">candidate portal</a> first, then run each stage here.</p></div>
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
      <button className="button ghost small" title="Leave this exam as it is and run a fresh one from the start" onClick={() => {
        if (!confirm('Start a new exam? This one stays as it is; you can reopen it by typing its name.')) return
        const fresh = `board-${Math.random().toString(36).slice(2, 7)}`
        sessionStorage.setItem('pariksha-cycle', fresh)
        history.replaceState(null, '', `/board?cycle=${fresh}`)
        transition(() => { setSelection(null); setStatus({}); setEntry(fresh); setCycle(fresh); setSection('applications') }, 'swap')
      }}><Plus size={15}/> Start a new exam</button>
      <button className={`icon-button${spinning ? ' spinning' : ''}`} aria-label="Refresh workspace" title="Refresh workspace"
        onClick={() => { setSpinning(true); void refresh().finally(() => setTimeout(() => setSpinning(false), 400)) }}><RefreshCw size={17}/></button>
    </header>
    <main className="content stage" key={section + cycle} data-want={guide.next}>
      <div className="page-heading"><div><h1>{section === 'overview' ? cycleLabel(cycle) : current.label}</h1><p>{current.desc}</p></div>
        {section === 'overview' && <Status tone={published?.kind === 'final' ? 'good' : 'warn'}>{activeName}</Status>}</div>
      <Message error={offline}/>
      {section !== 'overview' && guide.text && !loading && <div className="direction" role="note"><Compass size={20}/>
        <div><b>What to do here</b><p>{guide.text}</p></div>
        {guide.next && <button className="button secondary small" onClick={() => {
          const target = document.querySelector<HTMLElement>(`[data-next="${guide.next}"]`)
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' }); target?.focus({ preventScroll: true })
        }}>Show me</button>}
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
          {!intake?.closed && <button className="button secondary" data-next="simulate" disabled={disabled} onClick={() => void act('Eight people are applying and paying…',
            'Eight sample applicants applied. They are listed below.', () => apply(cycle, samples(8, intake?.submitted ?? 0)))}><Plus size={16}/> Add 8 sample applicants</button>}
          {intake?.pending && !intake.closed ? <button className="button primary" data-next="close" disabled={disabled || !(intake.paid + intake.waived)}
            onClick={() => {
              if (!confirm(`Close intake now? ${intake.pending} unpaid application${intake.pending === 1 ? '' : 's'} will lapse and cannot be paid afterwards.`)) return
              void act('Checking late payments and closing intake…', 'Intake closed. Unpaid applications lapsed.',
                () => api(`intake/${base}/close`, 'POST', { lapseUnpaid: true }))
            }}>Close intake at fee cutoff</button> :
          <button className="button primary" data-next="close" disabled={disabled || intake?.closed || !intake?.submitted}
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
            data-next="freeze" onClick={draft}><MapPin size={16}/> Freeze roster and issue cards</button></div>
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
        <Pane title="Answer sheets" desc="After the exam, each paper sheet is scanned and uploaded in two pieces. The reader then marks it. Fill in what each person answered."
          aside={scans?.absent.length ? <Status tone="neutral">{scans.absent.length} absent</Status> : undefined}>
          {Boolean(scans?.expected) && <Progress value={(scans?.accepted ?? 0) + (scans?.absent.length ?? 0)} total={scans?.expected ?? 0} label="Sheets scored or absent"/>}
          {!scans?.expected ? <Empty>Sheets can be uploaded once the roster is frozen.</Empty> : <>
            {!scans.locked && <label>Reason recorded when you mark someone absent<input value={absenceReason} onChange={event => setAbsenceReason(event.target.value)}/></label>}
            <SheetDesk cycle={cycle} api={api} act={act} disabled={disabled} names={names} missing={scans.missing} uploads={scans.uploads ?? []}
              absent={scans.absent} locked={scans.locked} absenceReason={absenceReason} paperKey={key?.papers}
              onScanned={(candidate, marks) => setScanned(current => ({ ...current, [candidate]: marks }))}/>
            {scans.missing.length > 1 && <div className="inline-actions"><button className="button ghost small" data-next="fill-all" disabled={disabled}
              onClick={() => void act('Uploading sample sheets…', 'Sample sheets queued for everyone left.', async () => {
                for (const seat of scans.missing) await scanCandidate(seat)
              })}>Fill everyone left with sample answers</button></div>}</>}
        </Pane>
        <Pane title="Review queue" desc="Enter the operator’s transcription for unclear marks, or dismiss a duplicate or corrupt upload."
          aside={scans?.reviews.length ? <Status tone="warn">{scans.reviews.length} waiting</Status> : undefined}>
          {scans?.reviews.length ? scans.reviews.map(item => <ReviewRow key={item.sha + item.candidate} cycle={cycle} token={token} item={item}
            name={names.get(item.candidate) ?? item.candidate} scanned={scanned[item.candidate]} disabled={disabled}
            onDecide={(reason, answers) => void act('Saving review…', 'Review saved.', () => api(`scan/uploads/${cycle}/${item.candidate}/${item.sha}/review`,
              'POST', { reason, answers }))}/>) : <Empty>No sheets are waiting for review.</Empty>}
        </Pane>
      </>}
      {section === 'scoring' && <>
        <Pane title="Answer key revisions" desc="Each new key rescores every accepted sheet across all shifts.">
          {scoring?.runs.length ? <ol className="timeline">{scoring.runs.map(run => <li key={run.version}>
            <span className={`bubble small${run.finishedAt ? ' filled' : ''}`} aria-hidden="true"><span>{run.version}</span></span>
            <div><b>Version {run.version}, {itemLabel(run.kind).toLowerCase()} key</b><p>{run.reason}</p></div>
            <Status tone={run.finishedAt ? 'good' : 'warn'}>{run.finishedAt ? `${run.scored} scored` : `${run.scored} of ${run.expectedCount}`}</Status>
          </li>)}</ol> : <Empty>No answer key yet. Publish the provisional key once every candidate has an accepted sheet or is recorded absent.</Empty>}
          <KeyEditor key={latest?.version ?? 0} papers={latest ? key?.papers : undefined} first={!latest} disabled={disabled}
            ready={sheetsSettled && !(latest && !latest.finishedAt) && !scoring?.objections.some(item => item.state === 'filed')}
            onPublish={(papers, reason, vacancies) => void act('Queuing the scoring run…', 'Key published. Every sheet is being marked again.',
              () => api(`scan/${base}/keys`, 'PUT', { version: (latest?.version ?? 0) + 1, kind: latest ? 'final' : 'provisional', reason, vacancies, papers }))}/>
          {scoring?.objections.some(item => item.state === 'filed') && <p className="hint">Decide every objection below before publishing a revised key.</p>}
        </Pane>
        <Pane title="Objections" desc="Upholding an objection refunds the candidate’s ₹100 fee.">
          {scoring?.objections.length ? scoring.objections.map(item => <div className="objection" key={item.id}>
            <div><b>Question {item.question}</b><p>{item.reason}</p></div>
            <div className="inline-actions"><Status tone={item.state === 'upheld' ? 'good' : item.state === 'rejected' ? 'bad' : 'neutral'}>{itemLabel(item.state)}</Status>
            {item.state === 'filed' && [true, false].map(uphold => <button key={String(uphold)} data-next={uphold ? 'decide' : undefined} className={uphold ? 'button primary small' : 'button secondary small'}
              disabled={disabled} onClick={() => void act('Saving decision…', uphold ? 'Objection upheld. Refund requested.' : 'Objection rejected.',
                () => api(`scan/objections/${item.id}/decision`, 'POST', { uphold }))}>{uphold ? 'Uphold and refund' : 'Reject'}</button>)}</div>
          </div>) : <Empty>No objections filed. Candidates file them from the Objections tab in their portal once the provisional key is out.</Empty>}
          {latest?.kind === 'provisional' && latest.finishedAt && !scoring?.objections.some(item => item.state === 'filed') && <div className="inline-actions">
            <button className="button secondary small" data-next="object" disabled={disabled} onClick={() => void act('Filing a sample objection with its ₹100 fee…',
              'Objection filed.', async () => `${await object(cycle, 4, 'The key marks the wrong option for question 4.')}`)}>A candidate objects to question 4</button></div>}
        </Pane>
        <Pane title="Marks and ranking" desc="Every scored candidate under the newest key, before or after release.">
          <Ranking rows={ranking ?? []} names={names}/>
        </Pane>
      </>}
      {section === 'jobs' && <JobsView token={token} cycle={cycle}/>}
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
              <button type="button" className="button secondary" data-next="release" disabled={disabled} onClick={() => void act('Releasing on the demo clock…',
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
            <tbody>{selection.map(item => <tr key={item.candidate}><td>{item.rank}</td><td>{names.get(item.candidate) ?? item.candidate}</td></tr>)}</tbody></table></div> :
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
  const needs = (item: Seat & { needs?: number }) => ['', 'Ground floor', 'Scribe', 'Ground floor and scribe'][item.needs ?? 0] || 'None'
  return <Pane title="Candidate roster" desc="Up to 100 eligible candidates for this cycle." aside={seats.length ? <span className="hint">{seats.length} shown</span> : undefined}>
    <div className="table-scroll"><table><thead><tr><th>Candidate</th><th>Needs</th><th>Centre</th><th>Shift</th><th>Seat</th><th>Admit card</th></tr></thead>
      <tbody>{seats.length ? seats.map(item => <tr key={item.id}><td>{item.name ?? 'Unnamed'}<small className="mono block">{item.id.slice(0, 8)}</small></td><td>{needs(item)}</td>
        <td>{centreName(item.centre)}</td><td>{item.shift ?? '—'}</td><td>{item.seat ?? '—'}</td>
        <td><Status tone={item.card === 'ready' ? 'good' : item.card ? 'warn' : 'neutral'}>{item.card ? itemLabel(item.card) : 'Awaiting allocation'}</Status></td></tr>) :
        <tr><td colSpan={6} className="empty-cell">No eligible candidates yet. Candidates appear once their fee is paid or waived.</td></tr>}</tbody></table></div>
  </Pane>
}
