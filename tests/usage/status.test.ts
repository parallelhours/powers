import { expect, test } from 'claude-code/testing'
import { link, start, step, unlink, usageCommand, world } from './helpers'
import { fakeServer } from './server'

const ON = { enabled: true, base_url: 'https://ph.example' } as const
const ENV = { TKPI_PAT: 'made-up-token' }
const T0 = 1_000_000
const iso = (ms: number) => new Date(ms).toISOString()
const last = (s: string[]) => s[s.length - 1]

test('no status line when all is well', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(srv.posts.length).toBe(1)
  expect(w.status.filter((s) => s !== '')).toEqual([])
})

test('status line when this session is not linked', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV, router: fakeServer().router })
  await start($)
  await step($)
  await w.clock.advance(10)
  expect(last(w.status)!.toLowerCase()).toContain('not linked')
  expect(last(w.status)!.length).toBeLessThan(80)
})

test('status line when the server is unreachable', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV, router: () => 'throw' })
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(10)
  expect(last(w.status)!.toLowerCase()).toContain('unreachable')
})

test('status line for conflicts', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  srv.answer = (event_id) => ({ event_id, status: 'conflict' })
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await start($)
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  expect(last(w.status)!.toLowerCase()).toContain('conflict')
})

test('status line for unavailable usage', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV, router: fakeServer().router })
  await start($)
  await link($, 'T1')
  w.setUsage(null)
  await step($)
  await w.clock.advance(10)
  expect(last(w.status)!.toLowerCase()).toContain('unavailable')
})

test('the status command reports counts, the last send and why', { options: ON }, async ($, on) => {
  const srv = fakeServer()
  const w = world(on, { env: ENV, router: srv.router })
  srv.timers.T1 = { start_time: iso(T0 - 1000), end_time: iso(T0 + 5000) }
  await start($)
  expect(await usageCommand($)).toContain('Last send: never')
  await link($, 'T1')
  await step($)
  await unlink($, 'T1', iso(T0 + 5000))
  await w.clock.advance(120_000)
  const text = await usageCommand($)
  expect(text).toContain('sent 1')
  expect(text).toMatch(/Last send: \d{4}-\d\d-\d\dT/)
})

test('off: only the status command, which says how to turn it on', async ($, on) => {
  const registered: string[] = []
  const w = world(on, { env: ENV, registered })
  await start($)
  await step($)
  await w.clock.advance(60_000)
  expect(registered).toEqual([])
  expect(w.sent).toEqual([])
  expect([...w.store.keys()]).toEqual([])
  expect(await usageCommand($)).toContain('/plugin')
})

test('never shows zero for what it could not read', { options: ON }, async ($, on) => {
  const w = world(on, { env: ENV, keysFail: true })
  await start($)
  const text = await usageCommand($)
  expect(text).not.toMatch(/Recorded 0|sent 0/)
  expect(text.toLowerCase()).toContain('unknown')
  void w
})
