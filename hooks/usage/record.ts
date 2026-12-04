// Pure helpers for the parallel-powers usage mod: no `$`, no I/O.
// Copyright (c) 2026 Parallel Hours LLC. PolyForm Noncommercial 1.0.0.

export type Category = 'main' | 'subagent' | 'adjacent'

// One model request. Token counts keep the Claude API's spelling; `toWire`
// maps them to the Parallel Hours usage-events contract.
export type UsageRecord = {
  event_id: string
  at: number
  category: Category
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_5m_input_tokens?: number
  ephemeral_1h_input_tokens?: number
  context_window_tokens?: number
}

export type Pending = { record: UsageRecord; session_id: string }

export type Counts = {
  recorded: number
  sent: number
  unavailable: number
  unassigned: number
  failed: number
  conflicts: number
  hook_errors: number
}

export const ZERO_COUNTS: Counts = { recorded: 0, sent: 0, unavailable: 0, unassigned: 0, failed: 0, conflicts: 0, hook_errors: 0 }

export type UsageLike = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_5m_input_tokens?: number
  ephemeral_1h_input_tokens?: number
  model?: string
}

function count(n: unknown): number {
  const v = Number(n)
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
}

export function toRecord(u: UsageLike, category: Category, at: number, eventId: string, model: string, contextWindow?: number): UsageRecord {
  const r: UsageRecord = {
    event_id: eventId,
    at,
    category,
    model: model || 'unknown',
    input_tokens: count(u.input_tokens),
    output_tokens: count(u.output_tokens),
    cache_read_input_tokens: count(u.cache_read_input_tokens),
    cache_creation_input_tokens: count(u.cache_creation_input_tokens),
  }
  if (u.ephemeral_5m_input_tokens !== undefined && u.ephemeral_1h_input_tokens !== undefined) {
    r.ephemeral_5m_input_tokens = count(u.ephemeral_5m_input_tokens)
    r.ephemeral_1h_input_tokens = count(u.ephemeral_1h_input_tokens)
  }
  if (category === 'main' && contextWindow !== undefined && contextWindow > 0) r.context_window_tokens = count(contextWindow)
  return r
}

// The Parallel Hours usage-events contract.
export function toWire(r: UsageRecord): Record<string, unknown> {
  const w: Record<string, unknown> = {
    event_id: r.event_id,
    occurred_at: new Date(r.at).toISOString(),
    category: r.category,
    model_id: modelId(r.model),
    input_tokens: r.input_tokens,
    output_tokens: r.output_tokens,
    cache_read_tokens: r.cache_read_input_tokens,
    cache_write_tokens: r.cache_creation_input_tokens,
  }
  if (r.ephemeral_5m_input_tokens !== undefined) w.cache_write_5m_tokens = r.ephemeral_5m_input_tokens
  if (r.ephemeral_1h_input_tokens !== undefined) w.cache_write_1h_tokens = r.ephemeral_1h_input_tokens
  if (r.context_window_tokens !== undefined) w.context_window_tokens = r.context_window_tokens
  return w
}

// The server accepts up to 100 of [A-Za-z0-9._:[]-]; e.g. Vertex's `@` becomes `-`.
function modelId(m: string): string {
  return m.replace(/[^A-Za-z0-9._:\[\]-]/g, '-').slice(0, 100) || 'unknown'
}

export type TokenSource = 'TKPI_PAT' | 'plugin setting' | 'none'

export type Config = {
  enabled: boolean
  baseUrl: string
  token: string
  tokenSource: TokenSource
}

export const DEFAULT_BASE_URL = 'https://parallelhours.io'

export function resolveConfig(options: Readonly<Record<string, unknown>>, env: { pat?: string; baseUrl?: string }): Config {
  const fromEnv = (env.pat ?? '').trim()
  const fromSetting = typeof options.token === 'string' ? options.token.trim() : ''
  const token = fromEnv || fromSetting
  const tokenSource: TokenSource = fromEnv ? 'TKPI_PAT' : fromSetting ? 'plugin setting' : 'none'
  const base = (env.baseUrl ?? '').trim() || (typeof options.base_url === 'string' && options.base_url.trim()) || DEFAULT_BASE_URL
  return { enabled: options.enabled === true, baseUrl: base.replace(/\/+$/, ''), token, tokenSource }
}

// HTTPS only, except a local test server.
export function isAllowedUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol === 'https:') return true
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
  } catch {
    return false
  }
}

// A Claude Code session linked to a Parallel Hours timer by the session skills.
export type Link = { session_id: string; timer_id: string; linked_at: number; stopped_at?: number }

// The timer a record belongs to, or undefined (unassigned). A record belongs to
// a link of its own session when it finished at or after the link's start (the
// later of `linked_at` and the timer's start) and before the stop. Never falls
// back to another session's timer.
export function assign(p: Pending, links: readonly Link[], timerStarts: Readonly<Record<string, number>> = {}): string | undefined {
  const at = p.record.at
  for (const l of links) {
    if (l.session_id !== p.session_id) continue
    const from = Math.max(l.linked_at, timerStarts[l.timer_id] ?? -Infinity)
    if (at < from) continue
    if (l.stopped_at !== undefined && at >= l.stopped_at) continue
    return l.timer_id
  }
  return undefined
}

export function linkKey(sessionId: string, timerId: string): string {
  return `link:${sessionId}:${timerId}`
}

// Timer IDs are UUIDs from Parallel Hours; refuse anything that couldn't be one.
export function isTimerId(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v)
}
