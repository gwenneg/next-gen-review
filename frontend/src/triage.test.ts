import { describe, expect, it } from 'vitest'
import type { Attention, Brief, PullRequest } from './api'
import { pr, review } from './test/data'
import { scorecard, verdict } from './triage'

const ind = (level: string, reason = '') => ({ level, reason })
// A brief that alone says skim.
const clean: Brief = {
  explain: 'It fixes a link.',
  risk: ind('low', 'Docs only.'),
  confidence: ind('high', 'Read it all.'),
  tests: ind('not_needed'),
  undo: ind('easy'),
  reach: ind('users'),
}
const passing: PullRequest = { ...pr, ciState: 'SUCCESS' }
const usage = { input: 1, cacheWrite: 1, cacheRead: 1, output: 1, thinking: 0, costUsd: 0.01 }
const point = (over: Partial<Attention>): Attention => ({ kind: 'unsure', title: 'Backoff', detail: '', source: 'model', checked: false, ...over })

describe('verdict', () => {
  const cases: { name: string; pr?: PullRequest; brief?: Partial<Brief> | null; attention?: Attention[]; headSha?: string; want: string }[] = [
    { name: 'all clear', want: 'Skim: Low risk, the AI is confident, CI passed, nothing to check.' },
    { name: 'every point ticked', attention: [point({ checked: true })], want: 'Skim: Low risk, the AI is confident, CI passed, nothing to check.' },
    { name: 'a point left', attention: [point({}), point({ checked: true })], want: 'Look closer: 1 point to check.' },
    { name: 'medium risk', brief: { risk: ind('medium') }, want: 'Look closer: Medium risk.' },
    { name: 'doubts', brief: { confidence: ind('medium') }, want: 'Look closer: The AI has doubts.' },
    { name: 'tests missing', brief: { tests: ind('missing') }, want: 'Look closer: Tests missing.' },
    { name: 'tests partial', brief: { tests: ind('partial') }, want: 'Look closer: Tests partial.' },
    { name: 'hard to undo', brief: { undo: ind('hard') }, want: 'Look closer: Hard to undo.' },
    { name: 'CI running', pr: { ...pr, ciState: 'PENDING' }, want: 'Look closer: CI has not passed yet.' },
    { name: 'no CI', pr: { ...pr, ciState: undefined }, want: 'Look closer: No CI.' },
    { name: 'high risk', brief: { risk: ind('high') }, want: 'Full review: High risk.' },
    { name: 'low confidence', brief: { confidence: ind('low') }, want: 'Full review: The AI is not confident.' },
    { name: 'CI failed', pr: { ...pr, ciState: 'FAILURE' }, want: 'Full review: CI failed.' },
    { name: 'CI error', pr: { ...pr, ciState: 'ERROR' }, want: 'Full review: CI failed.' },
    { name: 'older commit', headSha: 'old', want: 'Full review: New commits since this review.' },
    // A review that ran with this version, where claude didn't answer in the expected format.
    { name: 'no brief', brief: null, want: 'Full review: The AI gave no quick read of this PR.' },
    // The changed files can't be talked down: a sensitive file makes low risk medium, a diff too
    // long for the prompt makes high confidence medium. Ticking the point doesn't undo that.
    {
      name: 'sensitive files',
      attention: [point({ kind: 'sensitive', title: 'CI workflows', source: 'files', checked: true })],
      want: 'Look closer: Medium risk.',
    },
    { name: 'sensitive by the AI only', attention: [point({ kind: 'sensitive', checked: true })], want: 'Skim: Low risk, the AI is confident, CI passed, nothing to check.' },
    {
      name: 'diff too long',
      attention: [point({ kind: 'unchecked', source: 'files', checked: true })],
      want: 'Look closer: The AI has doubts.',
    },
    { name: 'reasons of both levels', brief: { risk: ind('high'), undo: ind('hard') }, want: 'Full review: High risk. Hard to undo.' },
  ]
  it.each(cases)('$name', (c) => {
    const brief = c.brief === null ? null : { ...clean, ...c.brief }
    const r = review({ status: 'done', brief, attention: c.attention ?? [], headSha: c.headSha ?? pr.headSha, usage })
    const v = verdict(c.pr ?? passing, r)!
    expect(`${v.label}: ${v.why}`).toBe(c.want)
  })

  it('waits for the review to be done', () => {
    expect(verdict(passing, review({ status: 'capped', brief: clean, usage }))).toBeUndefined()
  })

  it('suggests nothing for a review from before briefs were recorded', () => {
    expect(verdict(passing, review({ status: 'done', brief: null, usage: null }))).toBeUndefined()
  })
})

describe('scorecard', () => {
  it('shows the levels the verdict uses, and why they changed', () => {
    const attention = [point({ kind: 'sensitive', title: 'CI workflows', source: 'files' }), point({ kind: 'unchecked', source: 'files' })]
    const rows = scorecard(review({ status: 'done', brief: { ...clean, reach: ind('other_systems') }, attention }))
    expect(rows.map((r) => `${r.name} ${r.value} ${r.level} ${r.filled}`)).toEqual([
      'Risk Medium warn 2',
      'Confidence Medium warn 2',
      'Tests Not needed none 0',
      'Undo Easy good 1',
      'Reach Other systems info 3',
    ])
    expect(rows[0].reason).toBe('Docs only. Raised from low: the changed files include CI workflows.')
    expect(rows[1].reason).toBe('Read it all. Lowered from high: the diff was too long for the AI to see it all.')
  })
})
