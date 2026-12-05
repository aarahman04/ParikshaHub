import { useEffect, useState } from 'react'
import { ArrowDownToLine, ArrowRight, ArrowUpRight, BadgeCheck, BellRing, CalendarClock, CircleX, CreditCard,
  FileClock, ImagePlus, MapPin, ShieldCheck, Ticket } from 'lucide-react'
import { Brand, Message, Status, centreName, dateTime, districtCodes, districts, request } from './shared'

type Session = { id: string; token: string }
type Application = { exam: string; profile: { name: string }; reference: string | null; waived: boolean }
type Card = { state: string; token?: string; centre?: string; shift?: number; seat?: number }
type Result = { version: number; kind: string; current: boolean; reason: string; publishedAt: string; raw: number;
  normalised: number; rank: number; selected: boolean; method: string; sha: string;
  differences: { question: number; before: string[]; after: string[]; delta: number }[];
  history: { version: number; kind: string; publishedAt: string }[] }
type Notice = { channel: string; state: string; version: number }
type Key = { version: number; kind: string }
type Objection = { id: string; question: number; reason: string; state: string }
const saved = sessionStorage.getItem('pariksha-candidate')
const initialSession: Session | null = saved ? JSON.parse(saved) : null
const queryCycle = new URLSearchParams(location.search).get('cycle')
const validCycle = queryCycle && /^[a-z][a-z0-9-]{1,39}$/.test(queryCycle) ? queryCycle : 'recruitment-01'

export function Candidate() {
  const [session, setSession] = useState<Session | null>(initialSession)
  const [app, setApp] = useState<Application | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [key, setKey] = useState<Key | null>(null)
  const [notices, setNotices] = useState<Notice[]>([])
  const [objections, setObjections] = useState<Objection[]>([])
  const [revision, setRevision] = useState<number | undefined>()
  const [mode, setMode] = useState<'sign-in' | 'apply'>('sign-in')
  const [access, setAccess] = useState('')
  const [newCode, setNewCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [activity, setActivity] = useState<{ error?: string; pending?: string; text?: string }>({})
  const [statusError, setStatusError] = useState('')
  const [photo, setPhoto] = useState<File>()
  const [question, setQuestion] = useState(1)
  const [claim, setClaim] = useState('')
  const busy = Boolean(activity.pending)

  function login(value: Session) {
    sessionStorage.setItem('pariksha-candidate', JSON.stringify(value))
    setSession(value)
  }
  const signed = (path: string, method = 'GET', body?: object) => request(path, { method, body, token: session?.token })
  async function act(pending: string, success: string, work: () => Promise<unknown>) {
    setActivity({ pending })
    try {
      await work()
      setActivity({ text: success })
    } catch (error) { setActivity({ error: error instanceof Error ? error.message : 'The request could not be completed.' }) }
  }

  useEffect(() => {
    if (!session) return
    let cancelled = false
    async function read() {
      if (!session) return
      const token = session.token
      const id = session.id
      try {
        const application = await request(`intake/applications/${id}`, { token }) as Application
        if (cancelled) return
        setApp(application)
        setStatusError('')
        const path = `candidates/${id}`
        const rev = revision === undefined ? '' : `?revision=${revision}`
        const [activeCard, marks, history, version, claims] = await Promise.allSettled([
          request(`exam/${path}/card`, { token }), request(`results/${path}/results/${application.exam}${rev}`, { token }),
          request(`results/${path}/notifications`, { token }), request(`scan/cycles/${application.exam}/keys/latest`),
          request(`scan/${path}/objections`, { token }),
        ])
        if (cancelled) return
        if (activeCard.status === 'fulfilled') setCard(activeCard.value)
        if (marks.status === 'fulfilled') setResult(marks.value)
        else if (marks.reason instanceof Error && marks.reason.message.includes('No result')) setResult(null)
        if (history.status === 'fulfilled') setNotices(history.value)
        if (version.status === 'fulfilled') setKey(version.value)
        if (claims.status === 'fulfilled') setObjections(claims.value)
      } catch (error) {
        if (!cancelled) setStatusError(error instanceof Error ? error.message : 'Candidate services are unavailable.')
      }
    }
    void read()
    const timer = setInterval(() => void read(), 2200)
    return () => { cancelled = true; clearInterval(timer) }
  }, [session, revision])
  function logout() {
    sessionStorage.removeItem('pariksha-candidate')
    setSession(null); setApp(null); setCard(null); setResult(null); setKey(null); setActivity({})
    setNotices([]); setObjections([]); setRevision(undefined); setNewCode(''); setStatusError('')
  }

  return <div className="public-shell">
    <header className="public-header"><Brand/><div className="inline-actions">
      <a className="button secondary" href="/">Board workspace <ArrowUpRight size={16}/></a>
      {session && <button className="button secondary" onClick={logout}>Sign out</button>}</div></header>
    {!session ? <main className="sign-in">
      <div className="welcome"><span className="eyebrow">Candidate portal</span><h1>Your exam, from application to results</h1>
        <p>Apply for the recruitment examination, pay the fee, download your admit card and check your published result.</p>
        <div className="welcome-strip"><Ticket size={20}/><span>Saptagiri State Recruitment Board</span><ShieldCheck size={21}/></div>
      </div>
      <section className="panel auth-panel">
        <div className="tabs"><button className={mode === 'sign-in' ? 'selected' : ''} onClick={() => { setMode('sign-in'); setActivity({}) }}>Sign in</button>
          <button className={mode === 'apply' ? 'selected' : ''} onClick={() => { setMode('apply'); setActivity({}) }}>New application</button></div>
        {mode === 'sign-in' ? <><h2>Open your application</h2>
          <form onSubmit={event => {
            event.preventDefault()
            void act('Checking access…', '', async () => {
              const token = access.trim()
              const id = token.split('.')[0]
              await request(`intake/applications/${id}`, { token })
              login({ id, token })
            })
          }}><label>Candidate access code<input required value={access} type="password" onChange={event => setAccess(event.target.value)}/></label>
            <button className="button primary" disabled={busy}>Sign in <ArrowRight size={17}/></button></form>
          <button className="button secondary" disabled={busy} onClick={() => void act('Opening the demo candidate…', '', async () =>
            login(await request('intake/demo-session')))}>Use demo candidate</button></> :
          <><h2>Start an application</h2>
            <form onSubmit={event => {
              event.preventDefault()
              const value = new FormData(event.currentTarget)
              const preferences = [1, 2, 3].map(rank => String(value.get(`district${rank}`)))
              void act('Submitting application…', 'Application submitted.', async () => {
                if (new Set(preferences).size !== 3) throw new Error('Choose three different district preferences.')
                const newSession = await request('intake/enrolments', { method: 'POST', body: {
                  exam: value.get('exam'), preferences, needs: Number(value.has('ground')) + 2 * Number(value.has('scribe')),
                  waived: false, profile: { name: value.get('name'), birthDate: value.get('birth') },
                } })
                setNewCode(newSession.token)
                login(newSession)
              })
            }}>
              <label>Exam cycle<input name="exam" required defaultValue={validCycle} pattern="[a-z][a-z0-9\\-]{1,39}"/></label>
              <label>Full name<input name="name" required minLength={2} maxLength={80} autoComplete="name"/></label>
              <label>Date of birth<input name="birth" type="date" required min="1920-01-01" max="2010-01-01"/></label>
              <div className="district-inputs">{districtCodes.map((_, rank) =>
                <label key={rank}>District {rank + 1}<select name={`district${rank + 1}`} defaultValue={districtCodes[rank]}>
                  {districts.map((name, index) => <option value={districtCodes[index]} key={name}>{name}</option>)}
                </select></label>)}</div>
              <fieldset><legend>Accessibility requests</legend><label className="checkbox"><input type="checkbox" name="ground"/> Ground-floor seat</label>
                <label className="checkbox"><input type="checkbox" name="scribe"/> Scribe</label></fieldset>
              <button className="button primary" disabled={busy}>Submit application <ArrowRight size={17}/></button>
            </form></>}
        <Message {...activity}/>
      </section>
    </main> : <main className="candidate-workspace">
      <div className="page-heading"><div><span className="eyebrow">Candidate portal</span>
        <h1>{app?.profile?.name ?? 'Your application'}</h1><p>Application {session.id}</p></div>
        {app && <Status tone="good">{app.exam === 'demo' ? 'Demo examination' : app.exam}</Status>}</div>
      <Message {...activity} error={activity.error || statusError}/>
      {newCode && <section className="panel card-section"><h2>Keep your access code</h2>
        <p>Use this code to sign in again. Anyone with it can open your application.</p>
        <div className="inline-actions"><code className="access-code">{newCode}</code>
          <button className="button secondary" onClick={async () => { await navigator.clipboard.writeText(newCode); setCopied(true) }}>{copied ? 'Copied' : 'Copy code'}</button></div>
      </section>}
      <div className="candidate-grid">
        <section className="panel card-section"><div className="section-icon"><CreditCard size={20}/></div><h2>Application fee</h2>
          <p>Standard examination fee · ₹500</p>
          <Status tone={app?.reference || app?.waived ? 'good' : 'warn'}>{app?.waived ? 'Fee waived' : app?.reference ? 'Paid' : 'Awaiting payment'}</Status>
          {app && !app.reference && !app.waived && <div className="inline-actions">
            <button className="button primary" disabled={busy} onClick={() => void act('Contacting the payment simulator…',
              'Payment checked. Your status will update shortly.', () => signed(`intake/applications/${session.id}/pay`, 'POST'))}>Pay ₹500 (demo)</button>
            <button className="button secondary" disabled={busy} onClick={() => void act('Checking payment…',
              'Payment status checked.', () => signed(`intake/applications/${session.id}/reconcile`, 'POST'))}>Check payment</button></div>}
        </section>
        <section className="panel card-section"><div className="section-icon"><Ticket size={20}/></div><h2>Admit card</h2>
          <p>{card?.centre ? `${centreName(card.centre)} · Shift ${card.shift} · Seat ${card.seat}` :
            'Your centre and shift will appear here when the board allocates your seat.'}</p>
          <Status tone={card?.state === 'ready' ? 'good' : 'neutral'}>{card?.state === 'ready' ? 'Ready to download' :
            card?.state === 'queued' ? 'Preparing your PDF' : 'Awaiting allocation'}</Status>
          <div className="inline-actions">{card?.state === 'ready' && <>
            <button className="button primary" disabled={busy} onClick={() => void act('Downloading the current card…', 'Admit card downloaded.', async () => {
              const response = await fetch(`/api/exam/candidates/${session.id}/card.pdf`, { headers: { Authorization: `Bearer ${session.token}` } })
              if (!response.ok) throw new Error('The PDF is not ready. Refresh the candidate portal and try again.')
              const url = URL.createObjectURL(await response.blob())
              const link = document.createElement('a'); link.href = url; link.download = 'ParikshaHub-admit-card.pdf'; link.click()
              window.setTimeout(() => URL.revokeObjectURL(url), 1000)
            })}><ArrowDownToLine size={16}/> Download PDF</button>
            <a className="button secondary" href={`/verify/${card.token}`}>Verify card <ArrowUpRight size={15}/></a></>}</div>
          <form className="photo-form" onSubmit={event => {
            event.preventDefault()
            if (!photo) return
            void act('Uploading the photo…', 'Photo saved. A new card will appear if a seat has been allocated.', async () => {
              const file = photo
              if (file.size > 450000) throw new Error('Use a PNG photo under 450 KB.')
              const bytes = new Uint8Array(await file.arrayBuffer())
              const data = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
              return signed(`exam/candidates/${session.id}/photo`, 'PUT', { image: data })
            })
          }}><label>Photo (PNG, up to 700 × 700)<input type="file" accept="image/png" onChange={event => setPhoto(event.target.files?.[0])}/></label>
            <button className="button secondary" disabled={busy || !photo}><ImagePlus size={16}/> Update photo</button></form>
        </section>
      </div>
      <section className="panel card-section results-section">
        <div className="page-heading"><div><div className="section-icon"><BadgeCheck size={21}/></div><h2>Examination result</h2></div>
          {result && <Status tone={result.kind === 'final' && result.current ? 'good' : 'warn'}>{result.current ? `${result.kind === 'final' ? 'Final' : 'Provisional'} revision ${result.version}` : `Previous revision ${result.version}`}</Status>}</div>
        {result ? <>
          <div className="result-totals"><div><span>Raw marks</span><strong>{result.raw.toFixed(2)}</strong></div>
            <div><span>Normalised marks</span><strong>{result.normalised.toFixed(2)}</strong></div>
            <div><span>Merit rank</span><strong>{result.rank}</strong></div></div>
          <p>{result.kind === 'final' ? (result.selected ? 'Selected for a vacancy.' : 'Your rank falls outside the available vacancies.') : 'Selection will appear with the final result.'}</p>
          <p className="result-time"><CalendarClock size={16}/> {dateTime(result.publishedAt)} · {result.reason}</p>
          {result.history.length > 1 && <label className="revision-select">View revision<select value={revision ?? ''} onChange={event =>
            setRevision(event.target.value ? Number(event.target.value) : undefined)}>
            <option value="">Latest release</option>{result.history.map(item =>
              <option value={item.version} key={item.version}>Revision {item.version} ({item.kind})</option>)}</select></label>}
          {result.differences.length > 0 && <div className="table-scroll differences"><table><thead><tr><th>Question</th><th>Previous key</th><th>Revised key</th><th>Raw mark change</th></tr></thead>
            <tbody>{result.differences.map(item => <tr key={item.question}><td>{item.question}</td><td>{item.before.join(', ') || 'Dropped'}</td>
              <td>{item.after.join(', ') || 'Dropped'}</td><td>{item.delta > 0 ? '+' : ''}{item.delta}</td></tr>)}</tbody></table></div>}
          <details><summary>Scoring record</summary><p>Key {result.version} · normalisation {result.method}</p><code className="access-code">Sheet SHA-256 {result.sha}</code></details>
        </> : <p><FileClock size={17}/> No result has been released. Check again after the board’s announced time.</p>}
      </section>
      <div className="candidate-grid">
        <section className="panel card-section"><h2>Answer key objections</h2><p>Submit one objection per question for ₹100. The fee is refunded if upheld.</p>
          {key?.kind === 'provisional' && app ? <form className="objection-form" onSubmit={event => {
            event.preventDefault()
            void act('Filing your objection…', 'Objection received. Its payment and review status will appear here.', async () => {
              await signed(`scan/candidates/${session.id}/objections`, 'POST', { exam: app.exam, id: crypto.randomUUID(), question, reason: claim })
              setClaim('')
            })
          }}>
            <label>Question number<input type="number" min={1} max={150} required value={question} onChange={event => setQuestion(Number(event.target.value))}/></label>
            <label>Your reason<textarea required minLength={5} maxLength={300} value={claim} onChange={event => setClaim(event.target.value)}/></label>
            <button className="button primary" disabled={busy}>File objection</button>
          </form> : <p className="empty">{key ? 'The objection window has closed.' : 'Objections open when the provisional key is available.'}</p>}
          {objections.map(item => <div className="notice" key={item.id}><span>Question {item.question} · {item.reason}</span><Status tone={item.state === 'upheld' ? 'good' : 'neutral'}>{item.state}</Status></div>)}
        </section>
        <section className="panel card-section"><h2><BellRing size={18}/> Notices</h2>
          {notices.length ? notices.map(item => <div className="notice" key={item.channel + item.version}>
            <span>Revision {item.version} · {item.channel === 'sms' ? 'SMS' : 'WhatsApp'}</span>
            <Status tone={item.state === 'reached' ? 'good' : 'warn'}>{item.state}</Status></div>) :
            <p className="empty">Delivery updates will appear here after final results are published.</p>}
        </section>
      </div>
    </main>}
  </div>
}

export function Verification({ token }: { token: string }) {
  const [card, setCard] = useState<{ valid: boolean; state: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    request(`exam/verify/${encodeURIComponent(token)}`).then(setCard).catch(error => setError(String(error.message)))
  }, [token])
  return <div className="public-shell"><header className="public-header"><Brand/><a className="button secondary" href="/candidate">Candidate portal <ArrowUpRight size={16}/></a></header>
    <main className="verification panel"><span className="section-icon">{card?.valid ? <ShieldCheck/> : <MapPin/>}</span>
      <h1>Admit card verification</h1>
      {card ? <><Status tone={card.valid ? 'good' : 'warn'}>{card.valid ? 'Valid admit card' : 'Current card could not be verified'}</Status>
        <p>{card.valid ? 'The board recognises this QR code as a current admit card.' :
          card.state === 'replaced' ? 'This card has been replaced. Ask the candidate for their current PDF.' :
            'Ask the candidate to download their current admit card and try that QR code.'}</p></> :
        <Message pending={error ? undefined : 'Checking the QR code…'} error={error}/>}
      {card && !card.valid && <CircleX size={20} className="sr-only"/>}</main>
  </div>
}
