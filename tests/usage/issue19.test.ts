// The four confirmed causes in #19, as fixed made-up examples. Each shows the
// old hooks' arithmetic (a one-line model, no old code) and the mod's result.
import { expect, test } from 'claude-code/testing'
import { assign } from '../../hooks/usage/record'
import type { Link, Pending } from '../../hooks/usage/record'
import { USAGE, link, pending, start, step, unlink, usageCommand, world } from './helpers'
import { fakeServer } from './server'

const ON = { enabled: true, base_url: 'https://ph.example' } as const
const ENV = { TKPI_PAT: 'made-up-token' }
const T0 = 1_000_000
const iso = (ms: number) => new Date(ms).toISOString()
const tokens = (e: { input_tokens: number; output_tokens: number }) => e.input_tokens + e.output_tokens

test('1: ten replies are counted once each, not as running totals', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 60_000) }
  await start($)
  await link($, 'T1')
  for (let i = 0; i < 10; i++) await step($, undefined, `t${i}`)
  await unlink($, 'T1', iso(T0 + 60_000))
  await w.clock.advance(120_000)
  const per = tokens(USAGE)
  const old = Array.from({ length: 10 }, (_, i) => per * (i + 1)).reduce((a, b) => a + b, 0)
  const sent = srv.posts.flatMap((p) => p.body.events as unknown as { input_tokens: number; output_tokens: number }[]).reduce((a, e) => a + tokens(e), 0)
  expect(old).toBe(per * 55)
  expect(sent).toBe(per * 10)
})

test('2: a subagent finishing adds only its own requests, never the main session again', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV })
  await start($)
  await link($, 'T1')
  await step($, undefined, 'm1')
  await step($, undefined, 'm2')
  await step($, 'agent-1', 's1')
  await w.clock.advance(10)
  const cats = pending(w.store).map((p) => p.record.category).sort()
  expect(cats).toEqual(['main', 'main', 'subagent']) // the old hook re-read both main requests here
})

test('3: no matching link means unassigned, never the last active timer', () => {
  const links: Link[] = [{ session_id: 'other-session', timer_id: 'LAST-ACTIVE', linked_at: 0 }]
  const p: Pending = { session_id: 'this-session', record: { event_id: 'e', at: 10, category: 'main', model: 'm', input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  const oldFallback = links[links.length - 1]!.timer_id
  expect(oldFallback).toBe('LAST-ACTIVE')
  expect(assign(p, links)).toBe(undefined)
})

test('4: failed sends are counted and shown, not hidden', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV, router: () => 'throw' })
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(10)
  expect(w.store.get('counts')).toMatchObject({ failed: 1 })
  expect(await usageCommand($)).toContain('failed sends 1')
  expect(w.status[w.status.length - 1]!.toLowerCase()).toContain('unreachable')
})
