// parallel-powers usage mod: records each model request's token counts and
// sends them to the Parallel Hours timer the session is linked to (#19).
// Reads only token counts, the model and whether a request came from a
// subagent. Never reads prompts, answers, tool calls or messages.
// Copyright (c) 2026 Parallel Hours LLC. PolyForm Noncommercial 1.0.0.
import type { EngineInterface, Register } from 'claude-code'
import { type Category, type Config, type Counts, type Link, type Pending, type UsageLike, ZERO_COUNTS, assign, isAllowedUrl, isTimerId, linkKey, resolveConfig, toRecord, toWire } from './record'

const PENDING = 'pending:'
const UNASSIGNED = 'unassigned:'
const CLIENT_VERSION = '1.5.0'
const MINUTE = 60_000
const DAY = 86_400_000
const MAX_STORED = 5000 // records waiting, plus unassigned ones until they're folded
const FOLD_BATCH = 500
const UNASSIGNED_KEEP_MS = 7 * DAY
const MAX_RETRY_DAYS = 30
const POLL_MS = MINUTE // while a stopped timer waits to be sent
const IDLE_MS = 15 * MINUTE
const MAX_BACKOFF_MS = 60 * MINUTE
const COMMAND = 'parallelhours-usage'
const LINK = 'parallelhours_usage_link'
const UNLINK = 'parallelhours_usage_unlink'

type Live = {
  cfg: Config | undefined
  lastModel: string
  sending: boolean
  again: boolean
  looping: boolean
  polling: boolean
  backoff: number
  retryAt: number
  checkedAt: Record<string, number> // when an open link's timer was last asked about
  nudgedAt: number // when a request last started a pass
  problem: string | undefined
  unreachable: boolean
  unlinked: boolean
  conflicts: number
  unavailable: number
  shown: string | undefined
}

type Caps = { usage_events?: unknown; max_batch?: unknown; max_age_days?: unknown; account_id?: unknown }
type Daily = Record<string, { records: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number }>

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
  const keys = await $.store.keys()
  const waiting = keys.filter((k) => k.startsWith(PENDING)).length
  if (waiting >= MAX_STORED) {
    await bump($, { unavailable: 1 })
    $.ui.status('Parallel Hours usage: the local store is full, so new requests aren\'t recorded. Run /parallelhours-usage.')
    return
  }
  const spare = keys.filter((k) => k.startsWith(UNASSIGNED))
  if (waiting + spare.length >= MAX_STORED) await foldOldest($, spare, Math.max(waiting + spare.length - MAX_STORED + 1, FOLD_BATCH))
  const pending: Pending = { record: toRecord(u, category, at, crypto.randomUUID(), model, window), session_id: await $.session.id() }
  await $.store.set(PENDING + pending.record.event_id, pending)
  await bump($, { recorded: 1 })
}

// ---- Sending: runs only from $.clock timers, never inside a request. ----

// One pass soon; while a stopped timer waits, one chain polls again.
function kick($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>, delay = 0) {
  $.clock.after(delay, () => {
    void flush($, live, options)
      .catch(() => bump($, { hook_errors: 1 }).then(() => false))
      .then((busy) => {
        if (!busy || live.polling) return
        live.polling = true
        $.clock.after(live.backoff > 0 ? live.backoff : POLL_MS, () => {
          live.polling = false
          kick($, live, options)
        })
      })
  })
}

// Requests start at most one pass a minute; the store is read in full each pass.
async function nudge($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>) {
  const now = await $.clock.now()
  if (now - live.nudgedAt < POLL_MS) return
  live.nudgedAt = now
  kick($, live, options)
}

function loop($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>, delay: number) {
  $.clock.after(delay, () => {
    void flush($, live, options)
      .catch(() => bump($, { hook_errors: 1 }))
      .then((busy) => loop($, live, options, live.backoff > 0 ? live.backoff : busy ? POLL_MS : IDLE_MS))
  })
}

async function readAll($: EngineInterface, prefix: string): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>()
  for (const k of await $.store.keys()) {
    if (!k.startsWith(prefix)) continue
    const v = await $.store.get(k)
    if (v !== undefined) out.set(k, v)
  }
  return out
}

// Unassigned records give way to new work: the oldest become daily totals.
async function foldOldest($: EngineInterface, keys: string[], n: number) {
  const all: [string, Pending][] = []
  for (const k of keys) {
    const v = (await $.store.get(k)) as Pending | undefined
    if (v) all.push([k, v])
  }
  all.sort((a, b) => a[1].record.at - b[1].record.at)
  for (const [k, p] of all.slice(0, n)) {
    await addDaily($, p)
    await $.store.delete(k)
  }
}

async function addDaily($: EngineInterface, p: Pending) {
  const daily = { ...((await $.store.get('unassigned_daily')) as Daily | undefined) }
  const day = new Date(p.record.at).toISOString().slice(0, 10)
  const d = daily[day] ?? { records: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }
  d.records += 1
  d.input_tokens += p.record.input_tokens
  d.output_tokens += p.record.output_tokens
  d.cache_read_tokens += p.record.cache_read_input_tokens
  d.cache_write_tokens += p.record.cache_creation_input_tokens
  daily[day] = d
  for (const k of Object.keys(daily).sort().slice(0, -90)) delete daily[k]
  await $.store.set('unassigned_daily', daily)
}

async function getJson($: EngineInterface, cfg: Config, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await $.http.fetch(`${cfg.baseUrl}${path}`, { method: 'GET', headers: { authorization: `Bearer ${cfg.token}` }, redirect: 'manual', timeoutMs: 10_000 })
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(res.text) as Record<string, unknown>
  } catch {
    body = {}
  }
  return { status: res.status, body }
}

// Retention and assignment need no network. Returns the links waiting to send.
async function tidy($: EngineInterface, live: Live, now: number): Promise<{ pending: Map<string, Pending>; links: Link[] }> {
  const session = await $.session.id()
  const maxAgeDays = Math.min(MAX_RETRY_DAYS, Number((await $.store.get('max_age_days')) ?? MAX_RETRY_DAYS) || MAX_RETRY_DAYS)
  for (const [k, v] of await readAll($, UNASSIGNED)) {
    const p = v as Pending
    if (p.record.at < now - UNASSIGNED_KEEP_MS) {
      await addDaily($, p)
      await $.store.delete(k)
    }
  }
  // Records before links: a link made mid-pass is then always seen by the records read before it.
  const waiting = await readAll($, PENDING)
  const links = [...(await readAll($, 'link:')).values()] as Link[]
  const pending = new Map<string, Pending>()
  for (const [k, v] of waiting) {
    const p = v as Pending
    if (p.record.at < now - maxAgeDays * DAY) {
      await $.store.delete(k)
      await bump($, { unavailable: 1 })
    } else if (assign(p, links) === undefined) {
      if (p.session_id === session) live.unlinked = true
      await $.store.set(UNASSIGNED + p.record.event_id, p)
      await $.store.delete(k)
      await bump($, { unassigned: 1 })
    } else {
      pending.set(k, p)
    }
  }
  return { pending, links }
}

// One pass. Returns true when a stopped timer still waits to be sent.
async function flush($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>): Promise<boolean> {
  if (live.sending) {
    live.again = true
    return true
  }
  live.sending = true
  try {
    return await flushOnce($, live, options)
  } finally {
    showStatus($, live)
    live.sending = false
    if (live.again) {
      live.again = false
      kick($, live, options)
    }
  }
}

async function flushOnce($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>): Promise<boolean> {
  const cfg = await config($, live, options)
  if (!cfg.enabled) return false
  const now = await $.clock.now()
  const { pending, links } = await tidy($, live, now)
  // A link is ready when session-end said its timer stopped, or, for a link
  // still open (timer stopped on the website, or no session-end), every 15
  // minutes, to ask the server whether it stopped.
  const ready = links.filter(
    (l) =>
      [...pending.values()].some((p) => assign(p, [l]) === l.timer_id) &&
      (l.stopped_at !== undefined || now - (live.checkedAt[l.timer_id] ?? l.linked_at) >= IDLE_MS),
  )
  for (const l of links) {
    if (l.stopped_at !== undefined && !ready.includes(l)) await $.store.delete(linkKey(l.session_id, l.timer_id))
  }
  if (cfg.tokenSource === 'none') return false
  if (!isAllowedUrl(cfg.baseUrl)) {
    live.problem = 'The Parallel Hours URL must use HTTPS (plain http only for localhost). Nothing is sent.'
    return false
  }
  if (ready.length === 0) return false
  if ((await $.clock.now()) < live.retryAt) return true // backing off after a failure

  let caps: Caps
  try {
    const r = await getJson($, cfg, '/mcp/v1/usage/capabilities/')
    caps = r.status === 200 ? (r.body as Caps) : {}
  } catch {
    return failed($, live)
  }
  if (caps.usage_events !== 1 || typeof caps.account_id !== 'string') {
    live.problem = "This Parallel Hours server doesn't accept usage events yet. Records wait."
    return false
  }
  const known = (await $.store.get('account_id')) as string | undefined
  if (known === undefined) await $.store.set('account_id', caps.account_id)
  else if (known !== caps.account_id) {
    live.problem = 'The token belongs to a different Parallel Hours account than the one these records were made for. They are held, not sent.'
    return false
  }
  if (typeof caps.max_age_days === 'number') await $.store.set('max_age_days', caps.max_age_days)
  const batch = typeof caps.max_batch === 'number' && caps.max_batch > 0 ? Math.min(caps.max_batch, 500) : 100
  live.problem = undefined
  live.unreachable = false

  let waiting = false
  for (const l of ready) {
    if (l.stopped_at === undefined) live.checkedAt[l.timer_id] = now
    const outcome = await sendTimer($, live, cfg, l, pending, batch)
    if (outcome === 'stop') return true
    // Poll quickly only in the first hour after the stop; after that the loop's pace.
    if (outcome === 'wait' && now - (l.stopped_at ?? 0) < 60 * MINUTE) waiting = true
  }
  live.backoff = 0
  live.retryAt = 0
  return waiting
}

async function failed($: EngineInterface, live: Live): Promise<boolean> {
  live.unreachable = true
  await bump($, { failed: 1 })
  live.backoff = Math.min(MAX_BACKOFF_MS, live.backoff > 0 ? live.backoff * 2 : 2 * MINUTE)
  live.retryAt = (await $.clock.now()) + live.backoff
  return true
}

async function sendTimer($: EngineInterface, live: Live, cfg: Config, l: Link, pending: Map<string, Pending>, batch: number): Promise<'done' | 'wait' | 'stop'> {
  let timer: { status: number; body: Record<string, unknown> }
  try {
    timer = await getJson($, cfg, `/mcp/v1/timers/${encodeURIComponent(l.timer_id)}/`)
  } catch {
    await failed($, live)
    return 'stop'
  }
  if (timer.status === 404) {
    await $.store.delete(linkKey(l.session_id, l.timer_id)) // its records become unassigned
    return 'done'
  }
  if (timer.status === 401 || timer.status === 403) {
    live.problem = 'Parallel Hours refused the token. Nothing is sent.'
    return 'stop'
  }
  const start = Date.parse(String(timer.body.start_time ?? ''))
  const end = Date.parse(String(timer.body.end_time ?? ''))
  if (timer.status !== 200 || !Number.isFinite(start)) {
    await failed($, live)
    return 'stop'
  }
  if (!Number.isFinite(end)) return 'wait' // the server says it's still running
  const confirmed: Link = { ...l, stopped_at: end }
  const mine: [string, Pending][] = []
  for (const [k, p] of pending) {
    if (assign(p, [l]) !== l.timer_id) continue
    if (assign(p, [confirmed], { [l.timer_id]: start }) === l.timer_id) mine.push([k, p])
    else {
      await $.store.set(UNASSIGNED + p.record.event_id, p)
      await $.store.delete(k)
      await bump($, { unassigned: 1 })
    }
  }
  mine.sort((a, b) => a[1].record.at - b[1].record.at || (a[1].record.event_id < b[1].record.event_id ? -1 : 1))
  for (let i = 0; i < mine.length; i += batch) {
    const chunk = mine.slice(i, i + batch)
    const outcome = await postBatch($, live, cfg, l.timer_id, chunk)
    if (outcome !== 'done') return outcome
  }
  await $.store.delete(linkKey(l.session_id, l.timer_id))
  return 'done'
}

async function postBatch($: EngineInterface, live: Live, cfg: Config, timerId: string, chunk: [string, Pending][]): Promise<'done' | 'wait' | 'stop'> {
  const counters = { ...ZERO_COUNTS, ...((await $.store.get('counts')) as Partial<Counts> | undefined) }
  const body = JSON.stringify({ schema_version: 1, source: 'claude-code-mod', client_version: CLIENT_VERSION, events: chunk.map(([, p]) => toWire(p.record)), counters })
  let res
  try {
    res = await $.http.fetch(`${cfg.baseUrl}/mcp/v1/timers/${encodeURIComponent(timerId)}/usage-events/`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
      body,
      redirect: 'manual',
      timeoutMs: 15_000,
    })
  } catch {
    await failed($, live)
    return 'stop'
  }
  if (res.status === 409) return 'wait'
  if (res.status === 401 || res.status === 403) {
    live.problem = 'Parallel Hours refused the token. Nothing is sent.'
    return 'stop'
  }
  if (res.status !== 200) {
    await failed($, live)
    return 'stop'
  }
  live.unreachable = false
  let results: { event_id?: unknown; status?: unknown }[] = []
  try {
    results = ((JSON.parse(res.text) as { results?: unknown }).results ?? []) as typeof results
  } catch {
    results = []
  }
  const byId = new Map(results.map((r) => [String(r.event_id), String(r.status)]))
  for (const [k, p] of chunk) {
    const status = byId.get(p.record.event_id)
    if (status === 'saved' || status === 'duplicate') {
      await $.store.delete(k)
      await bump($, { sent: 1 })
      await $.store.set('last_sent_at', new Date(await $.clock.now()).toISOString())
    } else if (status === 'conflict') {
      await $.store.delete(k)
      live.conflicts++
      await bump($, { conflicts: 1 })
    } else if (status === 'rejected') {
      await $.store.delete(k)
      live.unavailable++
      await bump($, { unavailable: 1 })
    }
    // No result: it stays waiting and goes in a later batch.
  }
  return 'done'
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
  // Never earlier than now: a whole-second or wrong-zone time would drop linked work.
  // A later time is kept; the server's end_time filters records before sending.
  l.stopped_at = Math.max(Number.isFinite(parsed) ? parsed : 0, await $.clock.now())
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

async function serveTool($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>, kind: 'link' | 'unlink', input: Record<string, unknown>) {
  try {
    const text = kind === 'link' ? await linkTimer($, input) : await unlinkTimer($, input)
    if (kind === 'link') live.unlinked = false
    if (kind === 'unlink') kick($, live, options)
    return { result: text }
  } catch (err) {
    return { deny: err instanceof Error ? err.message : 'failed' }
  }
}

// One short line, only when something is wrong; cleared when all is well.
function statusLine(live: Live): string | undefined {
  if (live.problem) return 'Parallel Hours usage: not sent. Run /parallelhours-usage.'
  if (live.unreachable) return 'Parallel Hours unreachable; usage waits locally.'
  if (live.conflicts > 0) return `Parallel Hours usage: ${live.conflicts} conflict(s). Run /parallelhours-usage.`
  if (live.unlinked) return 'Usage not linked to a timer. Run session-start.'
  if (live.unavailable > 0) return `Usage unavailable for ${live.unavailable} request(s) (interrupted).`
  return undefined
}

function showStatus($: EngineInterface, live: Live) {
  const line = statusLine(live)
  if (line === live.shown) return
  live.shown = line
  $.ui.status(line)
}

function safely($: EngineInterface, work: () => Promise<void>) {
  void work().catch(() => bump($, { hook_errors: 1 }))
}

async function statusText($: EngineInterface, live: Live, options: Readonly<Record<string, unknown>>): Promise<string> {
  const cfg = await config($, live, options)
  if (!cfg.enabled) return 'Parallel Hours usage: off. Turn it on in /plugin (parallel-powers, "Send token usage").'
  let tally: string
  let lastSend = 'unknown'
  try {
    const counts = { ...ZERO_COUNTS, ...((await $.store.get('counts')) as Partial<Counts> | undefined) }
    const waiting = (await $.store.keys()).filter((k) => k.startsWith(PENDING)).length
    tally = `Recorded ${counts.recorded}, sent ${counts.sent}, waiting ${waiting}, unavailable ${counts.unavailable}, unassigned ${counts.unassigned}, failed sends ${counts.failed}, conflicts ${counts.conflicts}, errors ${counts.hook_errors}.`
    lastSend = ((await $.store.get('last_sent_at')) as string | undefined) ?? 'never'
  } catch {
    tally = 'Counts: unknown (the local store could not be read).'
  }
  const token = cfg.tokenSource === 'none' ? 'No Parallel Hours token: set TKPI_PAT or the token in /plugin. Nothing is sent.' : `Token from ${cfg.tokenSource}.`
  return [
    'Parallel Hours usage: on.',
    token,
    ...(live.problem ? [live.problem] : []),
    ...(live.unlinked ? ['This session is not linked to a timer, so its usage is unassigned. Start a session with /parallel-powers:session-start.'] : []),
    tally,
    `Last send: ${lastSend}`,
  ].join('\n')
}

export const register: Register = (on, options) => {
  const live: Live = { cfg: undefined, lastModel: 'unknown', sending: false, again: false, looping: false, polling: false, backoff: 0, retryAt: 0, checkedAt: {}, nudgedAt: -Infinity, problem: undefined, unreachable: false, unlinked: false, conflicts: 0, unavailable: 0, shown: undefined }

  on('session.start', async ($, e, next) => {
    const res = await next(e)
    try {
      await $.command.register({ name: COMMAND, description: 'Show what parallel-powers has recorded and sent to Parallel Hours' })
      if ((await config($, live, options)).enabled) {
        if (!live.looping) {
          live.looping = true
          loop($, live, options, 0) // send anything an earlier session left waiting
        }
        await registerTools($)
      }
    } catch {
      // A missing command or tool never stops the session.
    }
    return res
  })

  on('command.run', { command: COMMAND }, async ($) => {
    const text = await statusText($, live, options).catch(() => 'Parallel Hours usage: the status could not be read.')
    return { text, isTextDisplayOnly: true }
  })

  on('tool.run', { tool: 'mcp__parallel-powers__parallelhours_usage_link' }, async ($, e) => serveTool($, live, options, 'link', e as unknown as Record<string, unknown>))
  on('tool.run', { tool: 'mcp__parallel-powers__parallelhours_usage_unlink' }, async ($, e) => serveTool($, live, options, 'unlink', e as unknown as Record<string, unknown>))

  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    try {
      const cfg = await config($, live, options)
      if (!cfg.enabled) return r
      const category: Category = e.agentId === undefined ? 'main' : 'subagent'
      if (r.usage === null) {
        live.unavailable++
        void bump($, { unavailable: 1 }).then(() => nudge($, live, options))
      } else {
        const model = String(r.usage.model ?? '')
        if (category === 'main' && model) live.lastModel = model
        const usage = r.usage
        safely($, async () => {
          await keep($, usage, category, model)
          await nudge($, live, options)
        })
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
