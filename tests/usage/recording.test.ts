import { expect, test } from 'claude-code/testing'
import { ENABLED, MARKER, USAGE, compact, pending, start, step, stepResult, usageCommand, world } from './helpers'

const RECORD_KEYS = [
  'at', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'category', 'event_id',
  'input_tokens', 'model', 'output_tokens', 'ephemeral_5m_input_tokens', 'ephemeral_1h_input_tokens',
].sort()

test('forwards the stream and result unchanged', { options: ENABLED }, async ($, on) => {
  world(on)
  await start($)
  const { chunks, result } = await step($)
  expect(chunks).toEqual([{ kind: 'text', index: 0, text: `streamed ${MARKER}` }])
  expect(result).toEqual(stepResult(USAGE))
})

test('records only approved fields, never content', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  await step($, 'agent-1')
  await compact($)
  await w.clock.advance(10)
  for (const v of w.store.values()) expect(JSON.stringify(v).includes(MARKER)).toBe(false)
  for (const s of w.sent) expect(s.body.includes(MARKER)).toBe(false)
  const recs = pending(w.store).map((p) => p.record)
  expect(recs.length).toBe(2)
  expect(Object.keys(recs.find((r) => r.category === 'subagent')!).sort()).toEqual(RECORD_KEYS)
})

test('main, subagent and adjacent categories', { options: ENABLED }, async ($, on) => {
  const w = world(on, { compactUsage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 } })
  await start($)
  await step($)
  await step($, 'agent-1')
  await compact($)
  await w.clock.advance(10)
  const cats = pending(w.store).map((p) => p.record.category).sort()
  expect(cats).toEqual(['adjacent', 'main', 'subagent'])
  const adj = pending(w.store).find((p) => p.record.category === 'adjacent')!.record
  expect(adj).toMatchObject({ model: 'claude-test-1', input_tokens: 5, output_tokens: 6 })
})

test('context window only on main records', { options: ENABLED }, async ($, on) => {
  const w = world(on, { window: 200_000 })
  await start($)
  await step($)
  await step($, 'agent-1')
  await w.clock.advance(10)
  const byCat = Object.fromEntries(pending(w.store).map((p) => [p.record.category, p.record]))
  expect(byCat.main!.context_window_tokens).toBe(200_000)
  expect('context_window_tokens' in byCat.subagent!).toBe(false)
})

test('records carry the engine session id', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  w.setSession('S2')
  await step($)
  await w.clock.advance(10)
  expect(pending(w.store)[0]!.session_id).toBe('S2')
})

test('null usage makes no record and counts as unavailable', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  w.setUsage(null)
  await step($)
  await w.clock.advance(10)
  expect(pending(w.store)).toEqual([])
  expect(w.store.get('counts')).toMatchObject({ unavailable: 1 })
})

test('disabled records nothing and sends nothing', async ($, on) => {
  const w = world(on, { env: { TKPI_PAT: 'made-up' } })
  await start($)
  await step($)
  await w.clock.advance(10)
  expect(pending(w.store)).toEqual([])
  expect(w.sent).toEqual([])
})

test('failures never block the request', { options: ENABLED }, async ($, on) => {
  const w = world(on, { router: () => 'throw', storeFails: true })
  await start($)
  const { result } = await step($)
  expect(result).toEqual(stepResult(USAGE))
  await w.clock.advance(10)
})

test('concurrent counter updates both count', { options: ENABLED }, async ($, on) => {
  const w = world(on)
  await start($)
  w.setUsage(null)
  await Promise.all([step($, undefined, 't1', 0), step($, undefined, 't2', 0)])
  await w.clock.advance(10)
  expect(w.store.get('counts')).toMatchObject({ unavailable: 2 })
})

test('token comes from TKPI_PAT first, then the setting', { options: { enabled: true, token: 'from-setting' } }, async ($, on) => {
  const w = world(on, { env: { TKPI_PAT: 'from-env' } })
  await start($)
  const text = await usageCommand($)
  expect(text.includes('TKPI_PAT')).toBe(true)
  expect(text.includes('from-env')).toBe(false)
  expect(text.includes('from-setting')).toBe(false)
  for (const v of w.store.values()) expect(JSON.stringify(v).includes('from-')).toBe(false)
})

test('token falls back to the setting when TKPI_PAT is unset', { options: { enabled: true, token: 'from-setting' } }, async ($, on) => {
  world(on)
  await start($)
  const r = await usageCommand($)
  expect(r.includes('plugin setting')).toBe(true)
  expect(r.includes('from-setting')).toBe(false)
})

test('no token means nothing is sent and the status says why', { options: ENABLED }, async ($, on) => {
  world(on)
  await start($)
  const r = await usageCommand($)
  expect(r.toLowerCase().includes('no parallel hours token')).toBe(true)
})
