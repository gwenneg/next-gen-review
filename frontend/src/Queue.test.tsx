import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Queue } from './Queue'
import { fakeFetch } from './test/fakes'
import { options, pr, review } from './test/data'

const props = { latestReviews: new Map(), workerConnected: true, refreshing: false, onRefresh: () => {} }

describe('Queue', () => {
  it('shows each PR with why it is waiting, and its review', () => {
    const queue = { items: [pr], status: { refreshedAt: new Date().toISOString() }, tokenSource: 'GH_TOKEN' }
    const attention = [
      { kind: 'unchecked', title: 'Needs a run', detail: '', source: 'model', checked: false },
      { kind: 'decision', title: 'Retry forever?', detail: 'Your call.', source: 'model', checked: true },
      { kind: 'unsure', title: 'Backoff', detail: '', source: 'model', checked: false },
      { kind: 'sensitive', title: 'CI workflows', detail: 'Workflows run with secrets.', source: 'files', checked: false },
      { kind: 'scope', title: 'Renames a flag', detail: '', source: 'model', checked: false },
      { kind: 'breaking', title: 'New default', detail: '', source: 'model', checked: false },
    ]
    // A running review can report a little over its cap before the worker stops it.
    const running = review({ attention, tokensUsed: 600_000 })
    render(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', running]])} />)
    expect(screen.getByRole('heading', { name: 'Waiting for you (1)' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'o/r#7' }).getAttribute('href')).toBe(pr.url)
    expect(screen.getByText(/by octo · opened 3 days ago · updated 2 hours ago/)).toBeTruthy()
    expect(screen.getByText('CI failed')).toBeTruthy()
    expect(screen.getByText('Review requested from a team').getAttribute('title')).toBe('Teams requested on this PR: o/team')
    expect(screen.getByText(/GitHub token from GH_TOKEN · Checked just now/)).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.getByText('S')).toBeTruthy() // 12 changed lines
    expect(screen.getByText('CI failing').nextSibling!.textContent).toBe('1')
    expect(screen.getByRole('meter', { name: 'Tokens used' }).getAttribute('aria-valuenow')).toBe('500000')
    // No suggestion until the review is done.
    expect(screen.queryByText('Full review', { selector: '.banner *' })).toBeNull()
    // The card shows the most pressing points first, with why on hover, and says how many are left.
    const shown = within(screen.getByText('Check before merging (1/6)').parentElement!).getAllByRole('listitem')
    expect(shown.map((li) => li.textContent)).toEqual([
      'Sensitive CI workflows',
      'Breaking New default',
      'Your call Retry forever?',
      'Unsure Backoff',
      'Scope Renames a flag',
    ])
    expect(shown[0].getAttribute('title')).toBe('Workflows run with secrets.')
    expect((within(shown[2]).getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('1 more in Details')).toBeTruthy()
  })

  it('shows the review details only when asked, over the page', async () => {
    const queue = { items: [pr], status: {}, tokenSource: 'default' }
    const usage = { input: 1, cacheWrite: 1, cacheRead: 1, output: 1, thinking: 0, costUsd: null }
    const done = review({ status: 'capped', tokensUsed: 600_000, result: '## Findings', usage })
    const { rerender } = render(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', done]])} />)
    expect(screen.queryByRole('heading', { name: 'Findings' })).toBeNull()
    // An ended review shows its tokens, without a meter. claude gives the cost only at its result.
    expect(screen.queryByRole('meter')).toBeNull()
    expect(screen.getByText(/600,000 tokens/).parentElement!.textContent).toBe('about 600,000 tokens · cost unknown: the run stopped early')
    expect(screen.getByText(/the output of its last message is an estimate/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByRole('dialog', { name: 'Review of o/r#7' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Findings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start the review' })).toBeNull()
    // Escape while typing with an input method ends the composition, not the details.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', isComposing: true })
    expect(screen.getByRole('dialog')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Details' }))
    // The browser's own close request, when the key event didn't reach the dialog.
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Review again opens the details with the form.
    await userEvent.click(screen.getByRole('button', { name: 'Review again' }))
    expect(screen.getByRole('button', { name: 'Start the review' })).toBeTruthy()
    // A live update renders the page again: the focus stays where the user is typing.
    await userEvent.click(screen.getByLabelText(/Context for the AI/))
    rerender(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', { ...done }]])} />)
    expect(document.activeElement).toBe(screen.getByLabelText(/Context for the AI/))
    await userEvent.click(screen.getByRole('button', { name: 'Close the details' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // A click outside the panel lands on the dialog itself and closes it. A text selection that
    // starts in the panel and ends outside it doesn't.
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    fireEvent.mouseDown(screen.getByRole('heading', { name: 'Findings' }))
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    await userEvent.click(screen.getByRole('dialog'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("shows a done review's suggestion, brief and tokens, and saves the ticks", async () => {
    const { calls } = fakeFetch({ '/api/reviews/1/attention/1': { status: 204 } })
    const queue = { items: [{ ...pr, ciState: 'SUCCESS' as const }], status: {}, tokenSource: 'default' }
    const ind = (level: string, reason = '') => ({ level, reason })
    const brief = {
      explain: 'Failed calls are tried again.',
      risk: ind('high', 'A loop could hammer the API.'),
      confidence: ind('medium', 'Did not run it.'),
      tests: ind('covered'),
      undo: ind('easy'),
      reach: ind('other_systems'),
    }
    const attention = [
      { kind: 'sensitive', title: 'CI workflows', detail: '', source: 'files', checked: true },
      { kind: 'decision', title: 'Retry forever?', detail: '', source: 'model', checked: false },
    ]
    const usage = { input: 1240, cacheWrite: 64_300, cacheRead: 512_000, output: 116_860, thinking: 71_200, costUsd: 2.3123 }
    const done = review({ status: 'done', brief, attention, usage, tokensUsed: 182_400 })
    render(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', done]])} />)
    expect(screen.getByText('Full review', { selector: '.banner strong' }).parentElement!.className).toBe('banner bad')
    expect(screen.getByText('High risk. The AI has doubts. 1 point to check.')).toBeTruthy()
    expect(screen.getByText('Failed calls are tried again.')).toBeTruthy()
    expect(screen.getByText('A loop could hammer the API.').parentElement!.textContent).toBe('RiskHighA loop could hammer the API.')
    expect(screen.getByText('Other systems')).toBeTruthy()
    expect(screen.getByText('Full review', { selector: '.stat-label' }).nextSibling!.textContent).toBe('1')
    // The tokens: one total, by kind when opened.
    expect(screen.getByText('182,400 tokens').parentElement!.textContent).toBe('182,400 tokens · $2.31 at API list price')
    expect(screen.getByText('Cache reads').nextSibling!.textContent).toBe('512,000')
    expect(screen.getByText('of which thinking: 71,200')).toBeTruthy()
    expect(screen.queryByText(/is an estimate/)).toBeNull() // claude's own count
    // A tick is saved by the point's index in the review's list, not its place on the card.
    const unticked = screen.getByRole('checkbox', { checked: false })
    await userEvent.click(unticked)
    expect(calls).toEqual(['PUT /api/reviews/1/attention/1'])
    expect((unticked as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Check before merging (2/2)')).toBeTruthy()
  })

  it('keeps a tick that could not be saved off, and says why', async () => {
    fakeFetch({ '/api/reviews/1/attention/0': { status: 500, body: { error: 'could not save the check' } } })
    const queue = { items: [pr], status: {}, tokenSource: 'default' }
    const attention = [{ kind: 'unsure', title: 'Backoff', detail: '', source: 'model', checked: false }]
    render(<Queue {...props} queue={queue} latestReviews={new Map([['PR_1', review({ status: 'done', attention })]])} />)
    // A review from before the tokens were recorded by kind.
    expect(screen.getByText('1,234 tokens')).toBeTruthy()
    await userEvent.click(screen.getByRole('checkbox'))
    expect(await screen.findByText('Could not save the tick: could not save the check')).toBeTruthy()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })

  it('saves the comment being edited when Escape closes the details', async () => {
    const posting = {
      main: '',
      comments: [{ id: 5, path: 'a.go', line: 4, side: 'RIGHT', body: 'Old.', inDiff: true }],
      posted: false,
      postedUrl: '',
      postedEvent: '',
      postingEnabled: true,
      postsAs: 'me',
    }
    const { calls } = fakeFetch({ '/api/reviews/1/posting': { body: posting }, '/api/reviews/1/posting/comments/5': { body: posting } })
    const queue = { items: [pr], status: {}, tokenSource: 'default' }
    render(<Queue {...props} queue={queue} latestReviews={new Map([['PR_1', review({ status: 'done' })]])} />)
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    await userEvent.click(screen.getByText('Comments for GitHub'))
    await userEvent.type(await screen.findByLabelText('Comment on a.go:4'), ' New.')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls).toContain('PUT /api/reviews/1/posting/comments/5')
  })

  it('says when nothing is waiting, and shows errors', () => {
    const { rerender } = render(<Queue {...props} queue={{ items: [], status: {}, tokenSource: 'default' }} />)
    expect(screen.getByText('Nothing is waiting for you.')).toBeTruthy()
    rerender(<Queue {...props} queue={{ items: [], status: { error: 'GitHub returned 502' }, tokenSource: 'default' }} loadError="conn refused" />)
    expect(screen.queryByText('Nothing is waiting for you.')).toBeNull()
    expect(screen.getByText('Last GitHub check failed: GitHub returned 502')).toBeTruthy()
    expect(screen.getByText('Could not load the queue: conn refused')).toBeTruthy()
  })

  it('refreshes on click, once at a time', () => {
    const onRefresh = vi.fn()
    const { rerender } = render(<Queue {...props} onRefresh={onRefresh} />)
    screen.getByRole('button', { name: 'Refresh' }).click()
    expect(onRefresh).toHaveBeenCalled()
    rerender(<Queue {...props} refreshing />)
    expect((screen.getByRole('button', { name: 'Refreshing…' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
