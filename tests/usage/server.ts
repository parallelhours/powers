// A made-up Parallel Hours server for the usage mod's tests. No real data.
import type { Reply, Sent } from './helpers'

export type Timer = { start_time: string; end_time: string | null }
export type Result = { event_id: string; status: string; reason?: string }

export type FakeServer = {
  router: (req: Sent) => Reply
  posts: { timer: string; body: { events: { event_id: string }[]; counters?: Record<string, number>; [k: string]: unknown }; raw: string }[]
  timers: Record<string, Timer>
  caps: Record<string, unknown> | null
  // Answer for each event; default 'saved'.
  answer: (eventId: string) => Result
  // Throw (a lost reply) for the next N posts.
  dropNext: number
  status: number
}

export function fakeServer(): FakeServer {
  const s: FakeServer = {
    posts: [],
    timers: {},
    caps: { usage_events: 1, max_batch: 100, max_age_days: 7, account_id: 'acct-1' },
    answer: (event_id) => ({ event_id, status: 'saved' }),
    dropNext: 0,
    status: 200,
    router: (req) => {
      const path = new URL(req.url).pathname
      if (path === '/mcp/v1/usage/capabilities/') return s.caps ? { status: 200, body: s.caps } : { status: 404, body: {} }
      const t = /^\/mcp\/v1\/timers\/([^/]+)\/$/.exec(path)
      if (t && req.method === 'GET') {
        const timer = s.timers[t[1]!]
        return timer ? { status: 200, body: { timer_id: t[1], task_id: 'task-1', ...timer } } : { status: 404, body: {} }
      }
      const p = /^\/mcp\/v1\/timers\/([^/]+)\/usage-events\/$/.exec(path)
      if (p && req.method === 'POST') {
        const body = JSON.parse(req.body)
        s.posts.push({ timer: p[1]!, body, raw: req.body })
        if (s.dropNext > 0) {
          s.dropNext--
          return 'throw'
        }
        if (s.status !== 200) return { status: s.status, body: {} }
        return { status: 200, body: { results: body.events.map((e: { event_id: string }) => s.answer(e.event_id)) } }
      }
      return { status: 404, body: {} }
    },
  }
  return s
}
