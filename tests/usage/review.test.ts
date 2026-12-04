// Findings from the independent review of PR #27.
import { expect, test } from 'claude-code/testing'
import { toRecord, toWire } from '../../hooks/usage/record'
import { ENABLED, link, links, start, step, unlink, world } from './helpers'
import { fakeServer } from './server'

const T0 = 1_000_000
const iso = (ms: number) => new Date(ms).toISOString()
const rec = (id: string, at: number) => ({ record: toRecord({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 'main', at, id, 'm'), session_id: 'OLD' })

test('unassigned records never block recording linked work', { options: ENABLED }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  for (let i = 0; i < 5000; i++) seed[`unassigned:u${i}`] = rec(`u${i}`, T0 - 1000 - i)
  const w = world(on, { seed })
  await start($)
  await link($, 'T1')
  await step($)
  await w.clock.advance(10)
  const keys = [...w.store.keys()]
  expect(keys.filter((k) => k.startsWith('pending:')).length).toBe(1)
  expect(keys.filter((k) => k.startsWith('unassigned:')).length).toBeLessThan(5000)
  expect(w.store.get('unassigned:u4999')).toBeUndefined() // the oldest is folded first
  expect(w.store.get('unassigned_daily')).toBeDefined()
})

test('a link made during a pass is seen by the records it read', { options: ENABLED }, async ($, on) => {
  const linkMidPass = (key: string, store: Map<string, unknown>) => {
    if (key === 'pending:late') store.set('link:S1:T1', { session_id: 'S1', timer_id: 'T1', linked_at: T0 - 10 })
  }
  const w = world(on, { seed: { 'pending:late': { ...rec('late', T0 - 5), session_id: 'S1' } }, onGet: linkMidPass })
  await start($)
  await w.clock.advance(10)
  expect(w.store.has('pending:late')).toBe(true)
})

test('requests close together share one pass over the store', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await w.clock.advance(10)
  const before = w.keyReads()
  for (let i = 0; i < 10; i++) await step($, undefined, `t${i}`)
  await w.clock.advance(10)
  expect(w.keyReads() - before).toBeLessThan(20)
})

test('model ids are fitted to what the server accepts', () => {
  const r = (m: string) => toWire(toRecord({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 'main', 0, 'e', m)).model_id
  expect(r('claude-opus-4-5@20251101')).toBe('claude-opus-4-5-20251101')
  expect(r('us.anthropic.claude-x:0[1m]')).toBe('us.anthropic.claude-x:0[1m]')
  expect(String(r('a'.repeat(150))).length).toBe(100)
})

test('a stop time earlier than the unlink never drops linked work', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await link($, 'T1')
  await w.clock.advance(1000)
  await step($)
  await unlink($, 'T1', iso(T0 + 500)) // whole seconds, or a wrong time zone
  expect(links(w.store)[0]!.stopped_at).toBeGreaterThanOrEqual(T0 + 1000)
})

test('requests carrying the token never follow redirects', { options: { enabled: true, base_url: 'https://ph.example' } }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: { TKPI_PAT: 'made-up-token' }, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(1000)
  expect(srv.posts.length).toBe(1)
  expect(w.sent.length).toBeGreaterThan(0)
  expect(w.sent.every((r) => r.redirect === 'manual')).toBe(true)
})
