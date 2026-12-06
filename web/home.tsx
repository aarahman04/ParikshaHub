import { ArrowUpRight, Landmark, UserRound } from 'lucide-react'
import { Brand, SheetArt } from './shared'
import { tourSteps } from './tour'

export function Home() {
  const started = Boolean(sessionStorage.getItem('pariksha-tour'))
  return <div className="public-shell home">
    <header className="public-header"><Brand/>
      <nav className="inline-actions" aria-label="Apps"><a className="button ghost" href="/candidate">Candidate portal</a>
        <a className="button ghost" href="/board">Board workspace</a></nav></header>
    <main className="home-main stage">
      <section className="home-hero">
        <div className="home-copy"><p className="kicker">Practice exam platform</p>
          <h1>Run a government recruitment exam, start to finish</h1>
          <p>A state recruitment board fills about 3,200 government jobs with one written exam. People apply and pay, get a seat and an
            admit card, sit the paper, and receive a ranked result. ParikshaHub is the software for every one of those steps.</p>
          <p>This copy runs on your computer with made-up people and practice payments, so nothing you do here is real.</p>
          <div className="inline-actions hero-actions"><a className="button primary large" href="/tour">{started ? 'Continue the guided run' : 'Start the guided run'}</a>
            <span>About three minutes. You play both the candidate and the exam board.</span></div></div>
        <SheetArt title="Answer sheet, shift 1"/>
      </section>

      <section className="home-flow">
        <h2>What happens in one exam</h2>
        <p>The guided run takes you through these eight steps in order. At each one you do one thing, then see the result.</p>
        <ol>{tourSteps.map((step, index) => <li key={step.id}>
          <span className="bubble small" aria-hidden="true"><span>{index + 1}</span></span>
          <div><b>{step.title}</b><span className={`who ${step.role}`}>{step.role === 'candidate' ? 'Candidate' : 'Exam board'}</span>
            <p>{step.real}</p></div></li>)}</ol>
      </section>

      <section className="doors">
        <h2>Or open one of the two apps directly</h2>
        <article className="door"><UserRound size={22}/><h3>Candidate portal</h3>
          <p>What an applicant uses: apply, pay, download the admit card and check the result. Press <b>Use demo candidate</b> to look at a finished application.</p>
          <a className="button secondary" href="/candidate">Open the candidate portal <ArrowUpRight size={15}/></a></article>
        <article className="door"><Landmark size={22}/><h3>Board workspace</h3>
          <p>What exam staff use to run each stage for everyone at once. Press <b>Open the local demo</b> to sign in. Each page says what to do there.</p>
          <a className="button secondary" href="/board">Open the board workspace <ArrowUpRight size={15}/></a></article>
      </section>
    </main>
  </div>
}
