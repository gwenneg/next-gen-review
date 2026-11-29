// Types and calls for the Go api. Keep in sync with backend/internal/github/queue.go and internal/queue.

export type Reason =
  | { kind: 'requested'; viaTeam?: boolean; teams?: string[] }
  | { kind: 'watched' }
  | { kind: 'new_commits' }

export type PullRequest = {
  id: string
  repo: string
  number: number
  title: string
  url: string
  author: string
  isDraft: boolean
  createdAt: string
  updatedAt: string
  additions: number
  deletions: number
  changedFiles: number
  headSha: string
  ciState?: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'ERROR' | 'EXPECTED'
  reasons: Reason[]
}

export type QueueResponse = {
  items: PullRequest[]
  status: { refreshedAt?: string; error?: string }
  tokenSource: string // the variable the GitHub token came from, or "default" when there is none
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.error ?? `${res.status} ${res.statusText}`)
  }
  return res.status === 204 ? (undefined as T) : res.json()
}

export const getQueue = () => call<QueueResponse>('GET', '/api/queue')
export const refreshQueue = () => call<QueueResponse>('POST', '/api/queue/refresh')
export const getWatchedRepos = () => call<{ repos: string[] }>('GET', '/api/watched-repos').then((r) => r.repos)
export const addWatchedRepo = (repo: string) => call<{ repo: string }>('POST', '/api/watched-repos', { repo })
export const removeWatchedRepo = (repo: string) => call<void>('DELETE', `/api/watched-repos/${repo}`)

// Reviews. Keep in sync with backend/internal/review/review.go.

export type ReviewOptions = {
  models: { value: string; label: string }[]
  efforts: string[]
  defaultModel: string
  defaultEffort: string
  defaultTokenCap: number
  minTokenCap: number
  maxTokenCap: number
  maxContextLength: number
}

// A point the maintainer should look at themselves. Keep in sync with backend/internal/review/attention.go.
export type Attention = {
  kind: string // sensitive, breaking, unsure, decision, unchecked or scope
  title: string
  detail: string
  path?: string
  source: string // "files": found in the changed files' paths, without the AI; "model": from the AI
  checked: boolean // ticked by the maintainer on the page
}

// The AI's quick read of the PR. Keep in sync with briefLevels in backend/internal/review/attention.go.
export type Indicator = { level: string; reason: string }
export type Brief = {
  explain: string
  risk: Indicator // low, medium or high
  confidence: Indicator // high, medium or low
  tests: Indicator // covered, partial, missing or not_needed
  undo: Indicator // easy or hard
  reach: Indicator // internal, users or other_systems
}

// The tokens a review used, by kind. The token cap counts all but the cache reads.
export type Usage = {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
  thinking: number // part of output
  costUsd: number | null // at API list price, from claude; null when the run stopped before claude's result
}

export type ReviewStatus = 'queued' | 'preparing' | 'running' | 'done' | 'failed' | 'canceled' | 'capped'

export type Review = {
  id: number
  prId: string
  repo: string
  number: number
  headSha: string
  model: string
  effort: string
  tokenCap: number
  context: string
  status: ReviewStatus
  cancelRequested: boolean
  sessionId: string
  tokensUsed: number
  result: string
  error: string
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  postedUrl: string // the GitHub review its comments were posted as, or empty
  attention: Attention[] // from the changed files when the review starts, then from the AI
  brief: Brief | null // null when the AI gave no answer
  usage: Usage | null // null when claude used no tokens, or for a review from before it was recorded
}

export type ReviewRequest = { prId: string; model: string; effort: string; tokenCap: number; context: string }

export const isActive = (r: Review) => ['queued', 'preparing', 'running'].includes(r.status)

export const getReviewOptions = () => call<ReviewOptions>('GET', '/api/review-options')
// workerConnected is false when the worker hasn't called the api lately: queued reviews won't start.
export type ReviewsResponse = { reviews: Review[]; workerConnected: boolean }
export const getReviews = (activeOnly = false) =>
  call<ReviewsResponse>('GET', activeOnly ? '/api/reviews?active=true' : '/api/reviews')
export const startReview = (req: ReviewRequest) => call<Review>('POST', '/api/reviews', req)
export const cancelReview = (id: number) => call<void>('POST', `/api/reviews/${id}/cancel`)
// index is the point's place in review.attention, as the api sent it.
export const checkAttention = (id: number, index: number, checked: boolean) =>
  call<void>('PUT', `/api/reviews/${id}/attention/${index}`, { checked })

// A review's comments for GitHub. Keep in sync with backend/internal/review/drafts.go.

export type Side = 'RIGHT' | 'LEFT'
export type ReviewComment = {
  id: number
  path: string
  line: number
  startLine?: number
  side: Side
  body: string
  inDiff: boolean // GitHub takes it inline; otherwise it's posted in the main comment
}
export type Posting = {
  main: string
  comments: ReviewComment[]
  posted: boolean
  postedUrl: string
  postedEvent: string
  postingEnabled: boolean // GH_REVIEW_TOKEN is set
  postsAs: string // its user
}
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'
export type NewComment = { path: string; line: number; startLine?: number; side: Side; body: string }

const posting = (id: number, path = '') => `/api/reviews/${id}/posting${path}`
export const getPosting = (id: number) => call<Posting>('GET', posting(id))
export const setMainComment = (id: number, body: string) => call<Posting>('PUT', posting(id, '/main'), { body })
export const addComment = (id: number, c: NewComment) => call<Posting>('POST', posting(id, '/comments'), c)
export const setComment = (id: number, cid: number, body: string) =>
  call<Posting>('PUT', posting(id, `/comments/${cid}`), { body })
export const deleteComment = (id: number, cid: number) => call<Posting>('DELETE', posting(id, `/comments/${cid}`))
export const postReview = (id: number, event: ReviewEvent) => call<Posting>('POST', posting(id, '/post'), { event })
