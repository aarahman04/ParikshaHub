import { useEffect, useMemo, useState } from 'react'
import { Printer } from 'lucide-react'
import { Brand, Status, request } from './shared'
import { printed } from './questions'

// Opened in a new tab from the Result tab. The portal hands the session over in localStorage, never in the URL.
type Handoff = { id: string; token: string; name?: string }
type Sheet = { exam: string; version: number; kind: string; shift: number; answers: (string | null)[]; key: string[][] }
type Result = { correct: number; wrong: number; blank: number; raw: number; normalised: number; rank: number; candidates?: number }
type Outcome = 'right' | 'wrong' | 'blank' | 'dropped'
const outcomeLabel: Record<Outcome, string> = { right: 'Right, +1', wrong: 'Wrong, −0.25', blank: 'Blank, 0', dropped: 'Dropped, +1 for everyone' }

export function handOverSheet(value: Handoff) { localStorage.setItem(`pariksha-sheet:${value.id}`, JSON.stringify(value)) }

export function AnswerSheet() {
  const query = new URLSearchParams(location.search)
  const id = query.get('id') ?? ''
  const exam = query.get('exam') ?? ''
  const version = Number(query.get('version'))
  const session: Handoff | null = (() => { try { return JSON.parse(localStorage.getItem(`pariksha-sheet:${id}`) ?? 'null') } catch { return null } })()
  const [sheet, setSheet] = useState<Sheet>()
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<'all' | Outcome>('all')

  useEffect(() => {
    if (!session) { setError('Open this page from the Result tab of the candidate portal.'); return }
    const path = encodeURIComponent(exam)
    Promise.all([request(`scan/candidates/${id}/sheets/${path}?version=${version}`, { token: session.token }),
      request(`results/candidates/${id}/results/${path}?revision=${version}`, { token: session.token })])
      .then(([sheetValue, resultValue]) => { setSheet(sheetValue); setResult(resultValue) })
      .catch(reason => setError(reason instanceof Error ? reason.message : 'The sheet could not be loaded.'))
  }, [])

  // Same rule as the scoring service: an empty key entry is a dropped question and counts as right for everyone.
  const rows = useMemo(() => sheet ? sheet.key.map((accepted, index) => {
    const answer = sheet.answers[index]
    const outcome: Outcome = !accepted.length ? 'dropped' : answer && accepted.includes(answer) ? 'right' : answer ? 'wrong' : 'blank'
    return { index, answer, accepted, outcome, question: printed(index, sheet.shift) }
  }) : [], [sheet])
  const count = (kind: Outcome) => rows.filter(row => row.outcome === kind).length
  const right = count('right') + count('dropped')
  const matches = !result || (result.correct === right && result.wrong === count('wrong') && result.blank === count('blank'))

  return <div className="public-shell sheet-page">
    <header className="public-header"><Brand/>{sheet && <button className="button secondary" onClick={() => print()}><Printer size={16}/> Print</button>}</header>
    <main className="sheet-main">
      {error ? <p className="message error">{error}</p> : !sheet ? <p className="hint">Loading your answer sheet…</p> : <>
        <section className="sheet-summary">
          <div><h1>{session?.name ?? 'Your'} answer sheet</h1>
            <p>Exam {sheet.exam}, shift {sheet.shift}. Marked against the {sheet.kind} key, revision {sheet.version}.</p></div>
          <dl className="sheet-totals">
            <div><dt>Right</dt><dd>{right}</dd></div><div><dt>Wrong</dt><dd>{count('wrong')}</dd></div>
            <div><dt>Blank</dt><dd>{count('blank')}</dd></div>
            <div><dt>Marks</dt><dd>{(right - count('wrong') * 0.25).toFixed(2)}</dd></div></dl>
          <p className="hint">Each right answer earns 1 mark, each wrong answer loses 0.25, a blank earns 0. A dropped question counts as right for everyone.
            {count('dropped') ? ` ${count('dropped')} question${count('dropped') === 1 ? ' was' : 's were'} dropped in this key.` : ''}</p>
          {!matches && <p className="message error">These counts differ from your released result. Report this to the board.</p>}
        </section>
        <nav className="sheet-filter" aria-label="Show questions">{(['all', 'right', 'wrong', 'blank', 'dropped'] as const).map(kind =>
          <button key={kind} className={filter === kind ? 'button primary small' : 'button secondary small'} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
            {kind === 'all' ? `All ${rows.length}` : `${kind[0].toUpperCase()}${kind.slice(1)} ${count(kind)}`}</button>)}</nav>
        <ol className="question-list">{rows.filter(row => filter === 'all' || row.outcome === filter).map(row =>
          <li key={row.index} className={`question ${row.outcome}`}>
            <header><b>Question {row.index + 1}</b><span className="hint">{row.question.topic}</span>
              <Status tone={row.outcome === 'wrong' ? 'bad' : row.outcome === 'blank' ? 'neutral' : 'good'}>{outcomeLabel[row.outcome]}</Status></header>
            <p>{row.question.question}</p>
            {row.accepted.length > 0 && !(row.accepted.length === 1 && row.accepted[0] === row.question.letter) &&
              <p className="hint key-note">The board's key ({row.accepted.join(' or ')}) differs from the answer this practice paper was printed with ({row.question.letter}). Marks follow the board's key.</p>}
            <ul>{row.question.options.map((text, choice) => {
              const letter = 'ABCD'[choice]
              const mine = row.answer === letter, key = row.accepted.includes(letter)
              return <li key={letter} className={`${mine ? 'mine' : ''}${key ? ' key' : ''}`}>
                <span className="bubble-letter">{letter}</span><span>{text}</span>
                <small>{[mine && 'Your answer', key && 'Key'].filter(Boolean).join(', ')}</small></li>
            })}</ul>
          </li>)}</ol>
      </>}
    </main>
  </div>
}
