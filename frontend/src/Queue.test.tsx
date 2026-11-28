import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Queue } from './Queue'
import { fakeFetch } from './test/fakes'
import { options, pr, review } from './test/data'

const props = { latestReviews: new Map(), workerConnected: true, refreshing: false, onRefresh: () => {} }

describe('Queue', () => {
  it('shows each PR with why it is waiting, and its review', () => {
    const queue = { items: [pr], status: { refreshedAt: new Date().toISOString() }, tokenSource: 'GH_TOKEN' }
    render(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', review()]])} />)
    expect(screen.getByRole('heading', { name: 'Waiting for you (1)' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'o/r#7' }).getAttribute('href')).toBe(pr.url)
    expect(screen.getByText(/by octo · opened 3 days ago · updated 2 hours ago/)).toBeTruthy()
    expect(screen.getByText('CI failed')).toBeTruthy()
    expect(screen.getByText('Review requested from a team').getAttribute('title')).toBe('Teams requested on this PR: o/team')
    expect(screen.getByText(/GitHub token from GH_TOKEN · Checked just now/)).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.getByText('S')).toBeTruthy() // 12 changed lines
    expect(screen.getByText('CI failing').nextSibling!.textContent).toBe('1')
  })

  it('shows the review details only when asked, over the page', async () => {
    const queue = { items: [pr], status: {}, tokenSource: 'default' }
    const done = review({ status: 'capped', tokensUsed: 600_000, result: '## Findings' })
    const { rerender } = render(<Queue {...props} queue={queue} reviewOptions={options} latestReviews={new Map([['PR_1', done]])} />)
    expect(screen.queryByRole('heading', { name: 'Findings' })).toBeNull()
    // A capped review goes over its cap: the meter stays within its range.
    expect(screen.getByRole('meter', { name: 'Tokens used' }).getAttribute('aria-valuenow')).toBe('500000')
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
