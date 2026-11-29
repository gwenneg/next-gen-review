// How much of the maintainer's time a reviewed PR needs, from the AI's brief, the points to look
// at and the PR's live state. The AI's risk and confidence are never trusted alone: the changed
// files' own rules can raise the risk or lower the confidence, and CI comes from the queue.
import type { Attention, Brief, Indicator, PullRequest, Review } from './api'

export type Level = 'good' | 'warn' | 'bad' | 'info' | 'none'

// One row of the scorecard. filled is how many of its 3 dots are lit.
export type Row = { name: string; value: string; level: Level; filled: number; reason: string }

type Scale = Record<string, { value: string; level: Level; filled: number }>

const scales: Record<keyof Omit<Brief, 'explain'>, { name: string; scale: Scale }> = {
  risk: {
    name: 'Risk',
    scale: {
      low: { value: 'Low', level: 'good', filled: 1 },
      medium: { value: 'Medium', level: 'warn', filled: 2 },
      high: { value: 'High', level: 'bad', filled: 3 },
    },
  },
  confidence: {
    name: 'Confidence',
    scale: {
      high: { value: 'High', level: 'good', filled: 3 },
      medium: { value: 'Medium', level: 'warn', filled: 2 },
      low: { value: 'Low', level: 'bad', filled: 1 },
    },
  },
  tests: {
    name: 'Tests',
    scale: {
      covered: { value: 'Covered', level: 'good', filled: 3 },
      partial: { value: 'Partial', level: 'warn', filled: 2 },
      missing: { value: 'Missing', level: 'bad', filled: 1 },
      not_needed: { value: 'Not needed', level: 'none', filled: 0 },
    },
  },
  undo: {
    name: 'Undo',
    scale: {
      easy: { value: 'Easy', level: 'good', filled: 1 },
      hard: { value: 'Hard', level: 'bad', filled: 3 },
    },
  },
  reach: {
    name: 'Reach',
    scale: {
      internal: { value: 'Internal', level: 'info', filled: 1 },
      users: { value: 'Users', level: 'info', filled: 2 },
      other_systems: { value: 'Other systems', level: 'info', filled: 3 },
    },
  },
}

const fromFiles = (attention: Attention[], kind: string) => attention.filter((a) => a.source === 'files' && a.kind === kind)

// The risk and confidence the card uses: the AI's, raised or lowered by the changed files.
function adjusted(brief: Brief, attention: Attention[]): Pick<Brief, 'risk' | 'confidence'> {
  let { risk, confidence } = brief
  const sensitive = fromFiles(attention, 'sensitive')
  if (risk.level === 'low' && sensitive.length > 0) {
    const what = sensitive.map((a) => a.title).join(', ')
    risk = { level: 'medium', reason: `${risk.reason} Raised from low: the changed files include ${what}.` }
  }
  if (confidence.level === 'high' && fromFiles(attention, 'unchecked').length > 0) {
    confidence = { level: 'medium', reason: `${confidence.reason} Lowered from high: the diff was too long for the AI to see it all.` }
  }
  return { risk, confidence }
}

// The scorecard rows, in the brief's order.
export function scorecard(review: Review): Row[] {
  if (!review.brief) return []
  const brief = { ...review.brief, ...adjusted(review.brief, review.attention) }
  return (Object.keys(scales) as (keyof typeof scales)[]).map((key) => {
    const { name, scale } = scales[key]
    const ind: Indicator = brief[key]
    const step = scale[ind.level] ?? { value: ind.level, level: 'none', filled: 0 }
    return { name, ...step, reason: ind.reason }
  })
}

export type Verdict = { label: 'Skim' | 'Look closer' | 'Full review'; level: 'good' | 'warn' | 'bad'; why: string }

// The suggestion on the card's banner, for a done review only. A review from before briefs and
// usage were recorded has neither: it gets no suggestion, rather than one it was never asked for.
export function verdict(pr: PullRequest, review: Review): Verdict | undefined {
  if (review.status !== 'done' || (!review.brief && !review.usage)) return undefined
  const full: string[] = []
  const closer: string[] = []
  if (review.headSha !== pr.headSha) full.push('New commits since this review')
  if (pr.ciState === 'FAILURE' || pr.ciState === 'ERROR') full.push('CI failed')
  else if (pr.ciState !== 'SUCCESS') closer.push(pr.ciState ? 'CI has not passed yet' : 'No CI')
  if (!review.brief) {
    full.push("The AI gave no quick read of this PR")
  } else {
    const { risk, confidence } = adjusted(review.brief, review.attention)
    const { tests, undo } = review.brief
    if (risk.level === 'high') full.push('High risk')
    if (risk.level === 'medium') closer.push('Medium risk')
    if (confidence.level === 'low') full.push('The AI is not confident')
    if (confidence.level === 'medium') closer.push('The AI has doubts')
    if (tests.level === 'missing' || tests.level === 'partial') closer.push(`Tests ${scales.tests.scale[tests.level].value.toLowerCase()}`)
    if (undo.level === 'hard') closer.push('Hard to undo')
  }
  const open = review.attention.filter((a) => !a.checked).length
  if (open > 0) closer.push(`${open} ${open === 1 ? 'point' : 'points'} to check`)
  if (full.length > 0) return { label: 'Full review', level: 'bad', why: sentences([...full, ...closer]) }
  if (closer.length > 0) return { label: 'Look closer', level: 'warn', why: sentences(closer) }
  return { label: 'Skim', level: 'good', why: 'Low risk, the AI is confident, CI passed, nothing to check.' }
}

const sentences = (parts: string[]) => parts.join('. ') + '.'
