import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isActive, type PullRequest, type QueueResponse, type Reason, type Review, type ReviewOptions } from './api'
import { AttentionList } from './Attention'
import { Banner, Scorecard, UsageDetails } from './Brief'
import { ReviewPanel } from './ReviewPanel'
import { verdict } from './triage'

const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
]

// "3 days ago" style text for an ISO date.
function timeAgo(iso: string): string {
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return ago.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}

// "3d" style text for the time since an ISO date.
function shortAge(iso: string): string {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  const letter: Partial<Record<Intl.RelativeTimeFormatUnit, string>> = { year: 'y', month: 'mo', day: 'd', hour: 'h', minute: 'm' }
  for (const [unit, size] of units) {
    if (seconds >= size) return `${Math.floor(seconds / size)}${letter[unit]}`
  }
  return 'now'
}

const day = 86_400_000
const ageLevel = (iso: string) => {
  const ms = Date.now() - new Date(iso).getTime()
  return ms < 2 * day ? 'good' : ms < 7 * day ? 'warn' : 'bad'
}

// The PR's size from its changed lines, with the color it's shown in.
function size(pr: PullRequest): { label: string; level: string } {
  const lines = pr.additions + pr.deletions
  if (lines < 10) return { label: 'XS', level: 'good' }
  if (lines < 100) return { label: 'S', level: 'good' }
  if (lines < 500) return { label: 'M', level: 'warn' }
  if (lines < 1000) return { label: 'L', level: 'bad' }
  return { label: 'XL', level: 'bad' }
}

function reasonText(r: Reason): string {
  switch (r.kind) {
    case 'requested':
      return r.viaTeam ? 'Review requested from a team' : 'Review requested from you'
    case 'watched':
      return 'Watched repo'
    case 'new_commits':
      return 'New commits since your review'
  }
}

const ci: Record<string, { text: string; level: string; icon: string }> = {
  SUCCESS: { text: 'CI passed', level: 'good', icon: '✓' },
  FAILURE: { text: 'CI failed', level: 'bad', icon: '✕' },
  ERROR: { text: 'CI failed', level: 'bad', icon: '✕' },
  PENDING: { text: 'CI running', level: 'info', icon: '●' },
  EXPECTED: { text: 'CI waiting', level: 'warn', icon: '●' },
}

const reviewState: Record<Review['status'], { text: string; level: string }> = {
  queued: { text: 'Waiting for the worker', level: 'warn' },
  preparing: { text: 'Downloading the code', level: 'info' },
  running: { text: 'Running', level: 'info' },
  done: { text: 'Done', level: 'good' },
  failed: { text: 'Failed', level: 'bad' },
  canceled: { text: 'Canceled', level: 'none' },
  capped: { text: 'Stopped at the token cap', level: 'warn' },
}

const n = (x: number) => x.toLocaleString('en')
const pct = (part: number, whole: number) => `${whole > 0 ? Math.min(100, (part / whole) * 100) : 0}%`

function Stat({ label, value, level, children }: { label: string; value: string; level?: string; children?: ReactNode }) {
  return (
    <div className={`stat ${level ?? ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-sub">{children}</span>
    </div>
  )
}

// The latest review's state, and the tokens it used: a live meter while it runs.
function ReviewSummary({ pr, latest, workerConnected, children }: { pr: PullRequest; latest?: Review; workerConnected: boolean; children: ReactNode }) {
  if (!latest) {
    return (
      <div className="review-summary">
        <div className="review-line">
          <span className="pill none">Not reviewed</span>
          {children}
        </div>
      </div>
    )
  }
  const state = reviewState[latest.status]
  const active = isActive(latest)
  const stalled = (latest.status === 'queued' || latest.status === 'preparing') && !workerConnected
  return (
    <div className="review-summary">
      <div className="review-line">
        <span className={`pill ${state.level} ${active ? 'live' : ''}`}>{state.text}</span>
        <span className="meta">
          {latest.model}, {latest.effort}
        </span>
        {latest.headSha !== pr.headSha && <span className="pill warn">Older commit</span>}
        {latest.postedUrl && (
          <a className="pill good" href={latest.postedUrl} target="_blank" rel="noreferrer">
            Posted
          </a>
        )}
        {children}
      </div>
      {active ? (
        <>
          <div
            className="meter live"
            role="meter"
            aria-label="Tokens used"
            aria-valuemin={0}
            aria-valuemax={latest.tokenCap}
            aria-valuenow={Math.min(latest.tokensUsed, latest.tokenCap)} // a capped review goes over
          >
            <span style={{ width: pct(latest.tokensUsed, latest.tokenCap) }} />
          </div>
          <span className="meta">
            {n(latest.tokensUsed)} / {n(latest.tokenCap)} tokens
          </span>
        </>
      ) : (
        <UsageDetails review={latest} />
      )}
      {stalled && <p className="error">The worker isn't connected: this review can't start.</p>}
    </div>
  )
}

// The review details of a PR, in a modal dialog over the page: the result, the comments for
// GitHub and the form. The browser keeps the focus in it while it's open.
function Details({ pr, onClose, children }: { pr: PullRequest; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  // The button that opened it, to give the focus back to.
  const [opener] = useState(() => document.activeElement)
  // Whether the last press started outside the panel: a text selection that ends there is no click outside.
  const pressedOutside = useRef(false)
  useEffect(() => {
    dialog.current?.showModal()
    closeButton.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [opener])
  // Blur first: a comment being edited saves when it loses focus, and an unmounted field never does.
  const close = () => {
    const field = document.activeElement
    if (field instanceof HTMLElement && dialog.current?.contains(field)) field.blur()
    onClose()
  }
  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label={`Review of ${pr.repo}#${pr.number}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        close()
      }}
      // The browser's own close request, such as Escape when the key event didn't reach us.
      onCancel={close}
      // A click outside the panel lands on the dialog itself: the panel fills it.
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => pressedOutside.current && e.target === e.currentTarget && close()}
    >
      <div className="drawer-body">
        <div className="drawer-head">
          <div>
            <a href={pr.url} target="_blank" rel="noreferrer">
              {pr.repo}#{pr.number}
            </a>
            <h3>{pr.title}</h3>
          </div>
          <button ref={closeButton} onClick={close} aria-label="Close the details">
            ✕
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

type CardProps = { pr: PullRequest; options?: ReviewOptions; latest?: Review; workerConnected: boolean }

// One PR as a small dashboard: the suggestion on top, then what the PR does, its numbers, the AI's
// scorecard and the points to check. The review details open over the page, not in the card.
function Card({ pr, options, latest, workerConnected }: CardProps) {
  // 'details' opens the review; 'form' opens it with the form to start one.
  const [open, setOpen] = useState<'details' | 'form'>()
  const s = size(pr)
  const c = pr.ciState && ci[pr.ciState]
  const total = pr.additions + pr.deletions
  const active = latest && isActive(latest)
  const primary = pr.reasons[0]?.kind ?? 'watched'
  const v = latest && verdict(pr, latest)
  return (
    <li className={`card reason-${primary}`}>
      {v && <Banner verdict={v} />}
      <div className="card-body">
        <div>
          <div className="card-head">
            <a href={pr.url} target="_blank" rel="noreferrer" className="card-ref">
              {pr.repo}#{pr.number}
            </a>
            {pr.isDraft && <span className="tag">Draft</span>}
            {c ? (
              <span className={`pill ${c.level}`}>
                <span aria-hidden="true">{c.icon}</span> {c.text}
              </span>
            ) : (
              <span className="pill none">No CI</span>
            )}
          </div>
          <h3 className="card-title" title={pr.title}>
            {pr.title}
          </h3>
          <div className="meta">
            by {pr.author} · opened {timeAgo(pr.createdAt)} · updated {timeAgo(pr.updatedAt)}
          </div>
          <div>
            {pr.reasons.map((r, i) => (
              <span
                key={i}
                className={`tag reason-${r.kind}`}
                title={r.kind === 'requested' && r.teams?.length ? `Teams requested on this PR: ${r.teams.join(', ')}` : undefined}
              >
                {reasonText(r)}
              </span>
            ))}
          </div>
        </div>
        {latest?.brief && <p className="explain">{latest.brief.explain}</p>}
        <div className="stats">
          <Stat label="Size" value={s.label} level={s.level}>
            <span className="add">+{n(pr.additions)}</span> <span className="del">−{n(pr.deletions)}</span>
            <span className="diffbar" aria-hidden="true">
              <span className="add-bar" style={{ width: pct(pr.additions, total) }} />
            </span>
          </Stat>
          <Stat label="Files" value={n(pr.changedFiles)} />
          <Stat label="Age" value={shortAge(pr.createdAt)} level={ageLevel(pr.createdAt)}>
            open
          </Stat>
          <Stat label="Activity" value={shortAge(pr.updatedAt)} level={ageLevel(pr.updatedAt)}>
            since update
          </Stat>
        </div>
        {latest?.brief && <Scorecard review={latest} />}
        {latest && latest.attention.length > 0 && <AttentionList review={latest} max={5} />}
        <ReviewSummary pr={pr} latest={latest} workerConnected={workerConnected}>
          <span className="card-actions">
            {latest && <button onClick={() => setOpen('details')}>Details</button>}
            {!active && options && (
              <button className="primary" onClick={() => setOpen('form')}>
                {latest ? 'Review again' : 'Review'}
              </button>
            )}
          </span>
        </ReviewSummary>
      </div>
      {open && (
        <Details pr={pr} onClose={() => setOpen(undefined)}>
          <ReviewPanel pr={pr} options={options} latest={latest} workerConnected={workerConnected} formOpen={open === 'form'} />
        </Details>
      )}
    </li>
  )
}

// The queue in numbers, above the cards.
function Summary({ items, latestReviews }: { items: PullRequest[]; latestReviews: Map<string, Review> }) {
  const reviews = items.map((pr) => latestReviews.get(pr.id))
  const verdicts = items.map((pr, i) => reviews[i] && verdict(pr, reviews[i]))
  const tiles = [
    { label: 'Waiting', value: items.length, level: 'info' },
    { label: 'Requested from you', value: items.filter((pr) => pr.reasons.some((r) => r.kind === 'requested' && !r.viaTeam)).length, level: 'info' },
    { label: 'CI failing', value: items.filter((pr) => pr.ciState === 'FAILURE' || pr.ciState === 'ERROR').length, level: 'bad' },
    { label: 'Reviews running', value: reviews.filter((r) => r && isActive(r)).length, level: 'warn' },
    { label: 'Reviewed', value: reviews.filter((r) => r?.status === 'done').length, level: 'good' },
    { label: 'Full review', value: verdicts.filter((v) => v?.label === 'Full review').length, level: 'bad' },
    { label: 'Look closer', value: verdicts.filter((v) => v?.label === 'Look closer').length, level: 'warn' },
    { label: 'Skim', value: verdicts.filter((v) => v?.label === 'Skim').length, level: 'good' },
  ]
  return (
    <div className="summary">
      {tiles.map((t) => (
        <div key={t.label} className={`stat ${t.value > 0 ? t.level : ''}`}>
          <span className="stat-label">{t.label}</span>
          <span className="stat-value">{t.value}</span>
        </div>
      ))}
    </div>
  )
}

type Props = {
  queue?: QueueResponse
  reviewOptions?: ReviewOptions
  latestReviews: Map<string, Review> // by PR id
  workerConnected: boolean
  loadError?: string
  refreshing: boolean
  onRefresh: () => void
}

export function Queue({ queue, reviewOptions, latestReviews, workerConnected, loadError, refreshing, onRefresh }: Props) {
  const status = queue?.status
  return (
    <section>
      <div className="section-head">
        <h2>Waiting for you{queue && ` (${queue.items.length})`}</h2>
        <span className="meta">
          {queue?.tokenSource && queue.tokenSource !== 'default' && `GitHub token from ${queue.tokenSource} · `}
          {status?.refreshedAt && `Checked ${timeAgo(status.refreshedAt)} `}
          <button onClick={onRefresh} disabled={refreshing}>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </span>
      </div>
      {loadError && <p className="error">Could not load the queue: {loadError}</p>}
      {status?.error && <p className="error">Last GitHub check failed: {status.error}</p>}
      {queue && queue.items.length === 0 && !status?.error && <p>Nothing is waiting for you.</p>}
      {queue && queue.items.length > 0 && <Summary items={queue.items} latestReviews={latestReviews} />}
      <ul className="cards">
        {queue?.items.map((pr) => (
          <Card key={pr.id} pr={pr} options={reviewOptions} latest={latestReviews.get(pr.id)} workerConnected={workerConnected} />
        ))}
      </ul>
    </section>
  )
}
