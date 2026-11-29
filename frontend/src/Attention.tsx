import { useState } from 'react'
import { checkAttention, type Attention, type Review } from './api'

// Each kind's label and color, and its place in the list: the most pressing first.
const kinds: Record<string, { label: string; level: string; rank: number }> = {
  sensitive: { label: 'Sensitive', level: 'bad', rank: 0 },
  breaking: { label: 'Breaking', level: 'warn', rank: 1 },
  decision: { label: 'Your call', level: 'watch', rank: 2 },
  unsure: { label: 'Unsure', level: 'info', rank: 3 },
  scope: { label: 'Scope', level: 'warn', rank: 4 },
  unchecked: { label: 'Not checked', level: 'none', rank: 5 },
}
const kindOf = (kind: string) => kinds[kind] ?? { label: kind, level: 'none', rank: 9 }

// The AI's own order stays within a kind: it lists the most important first. Each point keeps its
// index in the review's list, which the api saves the tick by.
const byKind = (items: Attention[]) =>
  items.map((a, index) => ({ ...a, index })).sort((a, b) => kindOf(a.kind).rank - kindOf(b.kind).rank)

const sourceText = { files: 'Found in the changed files', model: 'From the AI' }

// The points of a review the maintainer should look at themselves, to tick once checked. The card
// shows the first few; the details show them all, with why.
export function AttentionList({ review, max }: { review: Review; max?: number }) {
  const items = review.attention
  // Ticks not reloaded yet, for the list they were made on: a reload brings the saved ones.
  const [pending, setPending] = useState<{ items: Attention[]; ticks: Record<number, boolean> }>({ items, ticks: {} })
  const ticks = pending.items === items ? pending.ticks : {}
  const [error, setError] = useState<string>()
  const toggle = (index: number, checked: boolean) => {
    setError(undefined)
    setPending({ items, ticks: { ...ticks, [index]: checked } })
    checkAttention(review.id, index, checked).catch((e) => {
      setPending((p) => {
        const rest = { ...p.ticks }
        delete rest[index]
        return { ...p, ticks: rest }
      })
      setError(e.message)
    })
  }
  const sorted = byKind(items)
  const full = max === undefined
  const shown = full ? sorted : sorted.slice(0, max)
  const done = sorted.filter((a) => ticks[a.index] ?? a.checked).length
  return (
    <div className="attention">
      <span className="stat-label">
        Check before merging ({done}/{items.length})
      </span>
      <ul>
        {shown.map((a) => {
          const k = kindOf(a.kind)
          const checked = ticks[a.index] ?? a.checked
          return (
            <li key={a.index} className={`${k.level} ${checked ? 'checked' : ''}`} title={full ? undefined : a.detail}>
              <label>
                <input type="checkbox" checked={checked} onChange={(e) => toggle(a.index, e.target.checked)} />
                <span className={`kind ${k.level}`}>{k.label}</span> <strong>{a.title}</strong>
              </label>
              {full && (
                <>
                  {a.detail && <p>{a.detail}</p>}
                  <p className="meta">
                    {a.path && (
                      <>
                        <code>{a.path}</code> ·{' '}
                      </>
                    )}
                    {sourceText[a.source as keyof typeof sourceText] ?? a.source}
                  </p>
                </>
              )}
            </li>
          )
        })}
      </ul>
      {sorted.length > shown.length && <span className="meta">{sorted.length - shown.length} more in Details</span>}
      {error && <p className="error">Could not save the tick: {error}</p>}
    </div>
  )
}
