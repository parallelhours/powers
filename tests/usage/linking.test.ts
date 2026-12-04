import { expect, test } from 'claude-code/testing'
import { assign } from '../../hooks/usage/record'
import type { Link, Pending } from '../../hooks/usage/record'
import { ENABLED, link, links, pending, start, step, unlink, world } from './helpers'

function assigned(store: Map<string, unknown>) {
  const ls = links(store) as Link[]
  return pending(store).map((p) => assign(p as unknown as Pending, ls))
}

test('link uses the engine session id', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  w.setSession('S9')
  const r = await link($, 'T1')
  expect(JSON.stringify(r).includes('T1')).toBe(true)
  expect(links(w.store)).toEqual([{ session_id: 'S9', timer_id: 'T1', linked_at: 1_000_000 }])
})

test('records before the link are unassigned', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await step($)
  await w.clock.advance(1000)
  await link($, 'T1')
  await step($, undefined, 't2')
  await w.clock.advance(10)
  expect(assigned(w.store).sort()).toEqual(['T1', undefined])
})

test('after /clear new records are not assigned to the old link', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await link($, 'T1')
  await $.session.end({ reason: 'clear' } as never).catch(() => undefined)
  w.setSession('S2')
  await step($)
  await w.clock.advance(10)
  expect(assigned(w.store)).toEqual([undefined])
})

test('a resumed session keeps its link while the timer runs', { options: ENABLED }, async ($, on) => {
  const w = world(on, { seed: { 'link:S1:T1': { session_id: 'S1', timer_id: 'T1', linked_at: 500 } } })
  await start($)
  await step($)
  await w.clock.advance(10)
  expect(assigned(w.store)).toEqual(['T1'])
})

test('two sessions, two timers, no crossing', () => {
  const ls: Link[] = [
    { session_id: 'A', timer_id: 'TA', linked_at: 0 },
    { session_id: 'B', timer_id: 'TB', linked_at: 0 },
  ]
  const rec = (session_id: string): Pending => ({ session_id, record: { event_id: 'e', at: 10, category: 'main', model: 'm', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
  expect(assign(rec('A'), ls)).toBe('TA')
  expect(assign(rec('B'), ls)).toBe('TB')
})

test('no link means unassigned, never a fallback timer', { options: ENABLED }, async ($, on) => {
  const w = world(on, { seed: { 'link:OTHER:T1': { session_id: 'OTHER', timer_id: 'T1', linked_at: 0 } } })
  await start($)
  await step($)
  await w.clock.advance(10)
  expect(assigned(w.store)).toEqual([undefined])
})

test('unlink records the stop time and later records are unassigned', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', new Date(1_000_500).toISOString())
  await w.clock.advance(1000)
  await step($, undefined, 't2')
  await w.clock.advance(10)
  expect(links(w.store)[0]!.stopped_at).toBe(1_000_500)
  expect(assigned(w.store).sort()).toEqual(['T1', undefined])
})

test('the link starts at the timer start when that is later', () => {
  const l: Link = { session_id: 'A', timer_id: 'T', linked_at: 0 }
  const rec = (at: number): Pending => ({ session_id: 'A', record: { event_id: 'e', at, category: 'main', model: 'm', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
  expect(assign(rec(5), [l], { T: 10 })).toBe(undefined)
  expect(assign(rec(10), [l], { T: 10 })).toBe('T')
})

test('the tools are not registered when disabled', async ($, on) => {
  const registered: string[] = []
  world(on, { registered })
  await start($)
  expect(registered).toEqual([])
})

test('the tools are registered when enabled', { options: ENABLED }, async ($, on) => {
  const registered: string[] = []
  world(on, { registered })
  await start($)
  expect(registered.sort()).toEqual(['parallelhours_usage_link', 'parallelhours_usage_unlink'])
})

// A real session validates an MCP tool's result as a string, an array or nothing; the kit doesn't.
test('link and unlink answer with plain text', { options: ENABLED }, async ($, on) => {
  world(on)
  await start($)
  const a = (await link($, 'T1')) as { result?: unknown }
  const b = (await unlink($, 'T1', new Date(2_000_000).toISOString())) as { result?: unknown }
  expect(typeof a.result).toBe('string')
  expect(typeof b.result).toBe('string')
})
