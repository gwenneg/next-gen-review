import type { Review } from './api'
import { scorecard, type Verdict } from './triage'

const n = (x: number) => x.toLocaleString('en')
const usd = (x: number) =>
  x.toLocaleString('en', { style: 'currency', currency: 'USD', maximumFractionDigits: x < 0.1 ? 3 : 2 })

const verdictIcon = { good: '✓', warn: '◐', bad: '●' }

// The suggestion across the top of the card.
export function Banner({ verdict }: { verdict: Verdict }) {
  return (
    <div className={`banner ${verdict.level}`}>
      <strong>
        <span aria-hidden="true">{verdictIcon[verdict.level]}</span> {verdict.label}
      </strong>
      <span>{verdict.why}</span>
    </div>
  )
}

// The AI's indicators, one row each: a name, 3 dots, the value and why.
export function Scorecard({ review }: { review: Review }) {
  return (
    <div className="scorecard">
      {scorecard(review).map((r) => (
        <div key={r.name} className={`score ${r.level}`}>
          <span className="score-name">{r.name}</span>
          <span className="dots" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span key={i} className={i < r.filled ? 'on' : undefined} />
            ))}
          </span>
          <span className="score-value">{r.value}</span>
          <span className="score-reason">{r.reason}</span>
        </div>
      ))}
    </div>
  )
}

// What an ended review used: one total, and by kind on demand.
export function UsageDetails({ review }: { review: Review }) {
  const u = review.usage
  if (!u) return <span className="meta">{n(review.tokensUsed)} tokens</span>
  // Without claude's result, the run stopped early: the message it was writing is only estimated.
  const stopped = u.costUsd === null
  const cost = u.costUsd === null ? 'cost unknown: the run stopped early' : `${usd(u.costUsd)} at API list price`
  return (
    <details className="usage">
      <summary>
        <strong>
          {stopped && 'about '}
          {n(review.tokensUsed)} tokens
        </strong>{' '}
        · {cost}
      </summary>
      <table>
        <tbody>
          <tr>
            <th scope="row">Input</th>
            <td>{n(u.input)}</td>
            <td />
          </tr>
          <tr>
            <th scope="row">Cache writes</th>
            <td>{n(u.cacheWrite)}</td>
            <td />
          </tr>
          <tr>
            <th scope="row">Output</th>
            <td>{n(u.output)}</td>
            <td>of which thinking: {n(u.thinking)}</td>
          </tr>
          <tr>
            <th scope="row">Cache reads</th>
            <td>{n(u.cacheRead)}</td>
            <td>cheap, and not counted in the token cap</td>
          </tr>
        </tbody>
      </table>
      <p>
        The total counts input, cache writes and output, like the token cap. The cost is what the API would charge, as claude
        reports it: your subscription isn't billed per token.
        {stopped && ' The run stopped before claude gave its final count: the output of its last message is an estimate.'}
      </p>
    </details>
  )
}
