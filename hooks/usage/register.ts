// parallel-powers usage mod: records each model request's token counts and
// sends them to the Parallel Hours timer the session is linked to (#19).
// Reads only token counts, the model and whether a request came from a
// subagent. Never reads prompts, answers, tool calls or messages.
// Copyright (c) 2026 Parallel Hours LLC. PolyForm Noncommercial 1.0.0.
import type { EngineInterface, Register } from 'claude-code'
import { type Category, type Config, type Counts, type Link, type Pending, type UsageLike, ZERO_COUNTS, isTimerId, linkKey, resolveConfig, toRecord } from './record'

const PENDING = 'pending:'
const COMMAND = 'parallelhours-usage'
const LINK = 'parallelhours_usage_link'
const UNLINK = 'parallelhours_usage_unlink'

type Live = { cfg: Config | undefined; lastModel: string }

// Counter updates run one at a time: concurrent read-modify-writes lose updates.
let countsChain: Promise<void> = Promise.resolve()

async function applyCounts($: EngineInterface, patch: Partial<Counts>) {
  const now = { ...ZERO_COUNTS, ...((await $.store.get('counts')) as Partial<Counts> | undefined) }
  for (const [k, v] of Object.entries(patch) as [keyof Counts, number][]) now[k] = (now[k] ?? 0) + v
  await $.store.set('counts', now)
}

function bump($: EngineInterface, patch: Partial<Counts>): Promise<void> {
  countsChain = countsChain.then(() => applyCounts($, patch)).catch(() => undefined)
  return countsChain
}

async function config($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>): Promise<Config> {
  if (live.cfg) return live.cfg
  const [pat, baseUrl] = await Promise.all([$.env.get('TKPI_PAT'), $.env.get('TKPI_BASE_URL')])
  live.cfg = resolveConfig(options, { pat, baseUrl })
  return live.cfg
}

async function keep($: EngineInterface, u: UsageLike, category: Category, model: string) {
  const at = await $.clock.now()
  let window: number | undefined
  if (category === 'main') {
    try {
      window = (await $.session.usage()).context?.window
    } catch {
      window = undefined
    }
  }
  const pending: Pending = { record: toRecord(u, category, at, crypto.randomUUID(), model, window), session_id: await $.session.id() }
  await $.store.set(PENDING + pending.record.event_id, pending)
  await bump($, { recorded: 1 })
}

async function linkTimer($: EngineInterface, input: Record<string, unknown>): Promise<string> {
  if (!isTimerId(input.timer_id)) throw new Error('timer_id must be a Parallel Hours timer ID')
  const l: Link = { session_id: await $.session.id(), timer_id: input.timer_id, linked_at: await $.clock.now() }
  await $.store.set(linkKey(l.session_id, l.timer_id), l)
  return `Token usage from this session is now linked to timer ${l.timer_id}.`
}

async function unlinkTimer($: EngineInterface, input: Record<string, unknown>): Promise<string> {
  if (!isTimerId(input.timer_id)) throw new Error('timer_id must be a Parallel Hours timer ID')
  const key = linkKey(await $.session.id(), input.timer_id)
  const l = (await $.store.get(key)) as Link | undefined
  if (!l) return `This session has no link to timer ${input.timer_id}; nothing changed.`
  const parsed = typeof input.stopped_at === 'string' ? Date.parse(input.stopped_at) : NaN
  l.stopped_at = Number.isFinite(parsed) ? parsed : await $.clock.now()
  await $.store.set(key, l)
  return `Timer ${l.timer_id} stopped; its token usage will be sent.`
}

async function registerTools($: EngineInterface) {
  await $.tool.register({
    name: LINK,
    description: 'parallel-powers: link this Claude Code session\'s token usage to a Parallel Hours timer. Call right after start_timer with the timer_id it returned.',
    inputSchema: { type: 'object', properties: { timer_id: { type: 'string' } }, required: ['timer_id'], additionalProperties: false },
  })
  await $.tool.register({
    name: UNLINK,
    description: 'parallel-powers: tell the usage recorder a Parallel Hours timer stopped. Call right after stop_timer with the timer_id and the stop time (ISO 8601).',
    inputSchema: { type: 'object', properties: { timer_id: { type: 'string' }, stopped_at: { type: 'string' } }, required: ['timer_id', 'stopped_at'], additionalProperties: false },
  })
}

async function serveTool($: EngineInterface, kind: 'link' | 'unlink', input: Record<string, unknown>) {
  try {
    const text = kind === 'link' ? await linkTimer($, input) : await unlinkTimer($, input)
    return { result: { text } }
  } catch (err) {
    return { deny: err instanceof Error ? err.message : 'failed' }
  }
}

function safely($: EngineInterface, work: () => Promise<void>) {
  void work().catch(() => bump($, { hook_errors: 1 }))
}

async function statusText($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>): Promise<string> {
  const cfg = await config($, live, options)
  if (!cfg.enabled) return 'Parallel Hours usage: off. Turn it on in /plugin (parallel-powers, "Send token usage").'
  const counts = { ...ZERO_COUNTS, ...((await $.store.get('counts')) as Partial<Counts> | undefined) }
  const waiting = (await $.store.keys()).filter((k) => k.startsWith(PENDING)).length
  const token = cfg.tokenSource === 'none' ? 'No Parallel Hours token: set TKPI_PAT or the token in /plugin. Nothing is sent.' : `Token from ${cfg.tokenSource}.`
  return [
    'Parallel Hours usage: on.',
    token,
    `Recorded ${counts.recorded}, sent ${counts.sent}, waiting ${waiting}, unavailable ${counts.unavailable}, unassigned ${counts.unassigned}, failed sends ${counts.failed}, conflicts ${counts.conflicts}, errors ${counts.hook_errors}.`,
  ].join('\n')
}

export const register: Register = (on, options) => {
  const live: Live = { cfg: undefined, lastModel: 'unknown' }

  on('session.start', async ($, e, next) => {
    const res = await next(e)
    try {
      await $.command.register({ name: COMMAND, description: 'Show what parallel-powers has recorded and sent to Parallel Hours' })
      if ((await config($, live, options)).enabled) await registerTools($)
    } catch {
      // A missing command or tool never stops the session.
    }
    return res
  })

  on('command.run', { command: COMMAND }, async ($) => {
    const text = await statusText($, live, options).catch(() => 'Parallel Hours usage: the status could not be read.')
    return { text, isTextDisplayOnly: true }
  })

  on('tool.run', { tool: 'mcp__parallel-powers__parallelhours_usage_link' }, async ($, e) => serveTool($, 'link', e as unknown as Record<string, unknown>))
  on('tool.run', { tool: 'mcp__parallel-powers__parallelhours_usage_unlink' }, async ($, e) => serveTool($, 'unlink', e as unknown as Record<string, unknown>))

  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    try {
      const cfg = await config($, live, options)
      if (!cfg.enabled) return r
      const category: Category = e.agentId === undefined ? 'main' : 'subagent'
      if (r.usage === null) {
        void bump($, { unavailable: 1 })
      } else {
        const model = String(r.usage.model ?? '')
        if (category === 'main' && model) live.lastModel = model
        const usage = r.usage
        safely($, () => keep($, usage, category, model))
      }
    } catch {
      void bump($, { hook_errors: 1 })
    }
    return r
  })

  // The compaction request doesn't go through turn.step, and its usage has no
  // model: it takes the model of the session's last main request.
  on('session.compact', async ($, e, next) => {
    const res = await next(e)
    if (res.skip === undefined && res.usage) {
      const usage = res.usage
      safely($, async () => {
        if ((await config($, live, options)).enabled) await keep($, usage, 'adjacent', live.lastModel)
      })
    }
    return res
  })
}
