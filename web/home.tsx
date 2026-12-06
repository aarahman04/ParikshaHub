import { ArrowUpRight, Landmark, UserRound } from 'lucide-react'
import { Brand, SheetArt } from './shared'

// Each button starts its own exam cycle, so the two runs never step on each other.
const fresh = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 7)}`

export function Home() {
  return <div className="public-shell home">
    <header className="public-header"><Brand/>
      <nav className="inline-actions" aria-label="Apps"><a className="button ghost" href="/candidate">Candidate portal</a>
        <a className="button ghost" href="/board">Board workspace</a></nav></header>
    <main className="home-main stage">
      <section className="home-hero">
        <div className="home-copy"><p className="kicker">Practice exam platform</p>
          <h1>Run a government recruitment exam, start to finish</h1>
          <p>A state recruitment board fills about 3,200 jobs with one written exam. People apply and pay, get a seat and an admit card, sit a paper
            answer sheet, and receive a ranked result. ParikshaHub is the software for each of those steps.</p>
          <p>Everything runs on this computer with practice payments and simulated SMS, so nothing here is real. Pick one side and run a whole exam from it.</p></div>
        <SheetArt title="Answer sheet, shift 1"/>
      </section>

      <section className="doors">
        <h2>Two ways to run it</h2>
        <article className="door"><UserRound size={22}/><h3>Run as a candidate</h3>
          <p>Apply with your name and photo, pay the ₹500 fee, and stay in the portal. The board’s steps then happen by themselves, with a countdown:
            five other people apply, seats are assigned, your admit card arrives, you hand in your answer sheet, results come out, you can object to
            an answer, and the final result follows. About four minutes.</p>
          <a className="button primary" onClick={event => { event.currentTarget.href = `/candidate?start=1&cycle=${fresh('run')}` }}
            href="/candidate?start=1">Start as a candidate <ArrowUpRight size={15}/></a></article>
        <article className="door"><Landmark size={22}/><h3>Run as the board</h3>
          <p>Open a new, empty exam as the exam board. Add sample applicants with one button and watch them arrive, then close intake, assign seats,
            scan answer sheets, publish the key, decide an objection and release results. Every page says what to press next and highlights it.</p>
          <a className="button primary" onClick={event => { event.currentTarget.href = `/board?cycle=${fresh('board')}&section=applications` }}
            href="/board">Start as the board <ArrowUpRight size={15}/></a></article>
        <p className="hint">Either side has a Start over button to run again as a new person or a new exam. The board still opens the seeded <b>demo</b> exam if you type it in Exam cycle.</p>
      </section>
    </main>
  </div>
}
