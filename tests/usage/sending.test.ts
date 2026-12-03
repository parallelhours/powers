import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { ENABLED, link, pending, start, step, unlink, usageCommand, world } from './helpers'
import { fakeServer } from './server'

const ON = { enabled: true, base_url: 'https://ph.example' } as const
const ENV = { TKPI_PAT: 'made-up-token' }
const T0 = 1_000_000
const iso = (ms: number) => new Date(ms).toISOString()
const DAY = 86_400_000

async function workedSession($: Engine, w: ReturnType<typeof world>, steps = 1) {
  await start($)
  await link($, 'T1')
  for (let i = 0; i < steps; i++) await step($, undefined, `t${i}`)
  await w.clock.advance(1000)
}

test('sends only after the timer stop is confirmed', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: null }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(srv.posts).toEqual([]) // the skill said stopped, the server says running
  srv.timers.T1.end_time = iso(T0 + 5000)
  await w.clock.advance(120_000)
  expect(srv.posts.length).toBe(1)
  expect(srv.posts[0]!.timer).toBe('T1')
  expect(w.sent.every((r) => r.headers.authorization === 'Bearer made-up-token')).toBe(true)
  expect(pending(w.store)).toEqual([])
})

test('nothing is sent while the timer is linked and running', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: null }
  await workedSession($, w)
  await w.clock.advance(600_000)
  expect(srv.posts).toEqual([])
})

test('a retry sends the same event ids and bytes', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  srv.dropNext = 1
  await workedSession($, w, 2)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(3_600_000)
  expect(srv.posts.length).toBe(2)
  expect(JSON.stringify(srv.posts[1]!.body.events)).toBe(JSON.stringify(srv.posts[0]!.body.events))
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ sent: 2, failed: 1 })
})

test('a duplicate reply counts as sent', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  srv.answer = (event_id) => ({ event_id, status: 'duplicate' })
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ sent: 1 })
})

test('a conflict is kept out and shown', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  srv.answer = (event_id) => ({ event_id, status: 'conflict' })
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ sent: 0, conflicts: 1 })
  expect((await usageCommand($)).includes('conflicts 1')).toBe(true)
  await w.clock.advance(3_600_000)
  expect(srv.posts.length).toBe(1) // never resent
})

test('a rejected event is dropped and counted unavailable', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  srv.answer = (event_id) => ({ event_id, status: 'rejected', reason: 'outside_timer' })
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ unavailable: 1 })
})

test('missing capabilities means nothing is sent', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  srv.caps = null
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(3_600_000)
  expect(srv.posts).toEqual([])
  expect(pending(w.store).length).toBe(1)
  expect((await usageCommand($)).toLowerCase().includes("doesn't accept usage events")).toBe(true)
})

test('an account change holds the old records', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  srv.caps = { usage_events: 1, max_batch: 100, max_age_days: 7, account_id: 'acct-2' }
  const w = world(on, { env: ENV, router: srv.router, seed: { account_id: 'acct-1' } })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(3_600_000)
  expect(srv.posts).toEqual([])
  expect(pending(w.store).length).toBe(1)
  expect((await usageCommand($)).toLowerCase().includes('different parallel hours account')).toBe(true)
})

test('unassigned records are deleted after 7 days, keeping daily totals', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  await start($)
  await step($) // no link: unassigned
  await w.clock.advance(120_000)
  expect(w.store.get('counts')).toMatchObject({ unassigned: 1 })
  expect([...w.store.keys()].some((k) => k.startsWith('unassigned:'))).toBe(true)
  await w.clock.advance(8 * DAY)
  expect([...w.store.keys()].some((k) => k.startsWith('unassigned:') || k.startsWith('pending:'))).toBe(false)
  const daily = w.store.get('unassigned_daily') as Record<string, { records: number; input_tokens: number }>
  expect(daily[iso(T0).slice(0, 10)]).toMatchObject({ records: 1, input_tokens: 10 })
  expect(srv.posts).toEqual([])
})

test('waiting records stop after the server age limit and count unavailable', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: null } // never stops
  await workedSession($, w)
  await w.clock.advance(31 * DAY)
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ unavailable: 1 })
})

test('a full store rejects new records and warns', { options: ON }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  for (let i = 0; i < 5000; i++) seed[`pending:x${i}`] = { session_id: 'old', record: { event_id: `x${i}`, at: T0, category: 'main', model: 'm', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  const w = world(on, { env: ENV, router: () => ({ status: 500, body: {} }), seed })
  await start($)
  await step($)
  await w.clock.advance(10)
  expect([...w.store.keys()].filter((k) => k.startsWith('pending:') || k.startsWith('unassigned:')).length).toBe(5000)
  expect(w.store.get('counts')).toMatchObject({ unavailable: 1 })
  expect(w.status.some((s) => s.toLowerCase().includes('full'))).toBe(true)
})

test('counters ride every batch', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(srv.posts[0]!.body.counters).toMatchObject({ recorded: 1 })
  expect(srv.posts[0]!.body).toMatchObject({ schema_version: 1, source: 'claude-code-mod', client_version: '1.5.0' })
})

test('the wire event uses the contract field names', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(Object.keys(srv.posts[0]!.body.events[0]!).sort()).toEqual([
    'cache_read_tokens', 'cache_write_1h_tokens', 'cache_write_5m_tokens', 'cache_write_tokens', 'category',
    'context_window_tokens', 'event_id', 'input_tokens', 'model_id', 'occurred_at', 'output_tokens',
  ])
})

test('plain http is refused except for localhost', { options: { enabled: true, base_url: 'http://ph.example' } }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(w.sent).toEqual([])
  expect((await usageCommand($)).includes('HTTPS')).toBe(true)
})

test('localhost over http is allowed', { options: { enabled: true, base_url: 'http://127.0.0.1:47811' } }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(srv.posts.length).toBe(1)
})

test('no token sends nothing', { options: ENABLED }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await workedSession($, w)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(w.sent).toEqual([])
})

test('a timer stopped elsewhere is sent without session-end', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: null }
  await workedSession($, w, 2)
  srv.timers.T1.end_time = iso(T0 + 60_000) // stopped on the website; no unlink
  await w.clock.advance(20 * 60_000)
  expect(srv.posts.length).toBe(1)
  expect(srv.posts[0]!.body.events.length).toBe(2)
  expect(pending(w.store)).toEqual([])
})

test('while the linked timer runs, the server is asked at most every 15 minutes', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: null }
  await workedSession($, w)
  await w.clock.advance(60 * 60_000)
  expect(w.sent.filter((r) => r.url.endsWith('/timers/T1/')).length).toBeLessThanOrEqual(5)
  expect(srv.posts).toEqual([])
})
