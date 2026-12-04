// Made-up engine and network beneath the parallel-powers usage mod, for `claude plugin test .`.
import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { HttpInit, ModelUsage, On, TurnStepResult, TurnUsage } from 'claude-code'

export const MARKER = 'SECRET-MARKER'

export const USAGE: TurnUsage = {
  input_tokens: 10,
  output_tokens: 20,
  cache_read_input_tokens: 30,
  cache_creation_input_tokens: 40,
  ephemeral_5m_input_tokens: 15,
  ephemeral_1h_input_tokens: 25,
  model: 'claude-test-1',
}

export function stepResult(usage: TurnUsage | null, turnId = 't1', index = 0): TurnStepResult {
  return {
    turnId,
    index,
    answer: `answer ${MARKER}`,
    toolUses: [{ name: 'Bash', input: { command: `echo ${MARKER}` } }],
    serverToolUses: [{ id: 's1', name: 'advisor', input: { q: MARKER }, startedAt: 1, endedAt: 2 }],
    stopReason: 'end_turn',
    usage,
  }
}

export type Sent = { method: string; url: string; body: string; headers: Record<string, string>; redirect?: string }
export type Reply = { status: number; body: unknown } | 'throw'
export type Router = (req: Sent) => Reply

export type World = {
  sent: Sent[]
  store: Map<string, unknown>
  clock: ReturnType<typeof mock.clock>
  setSession: (id: string) => void
  setUsage: (u: TurnUsage | null) => void
  status: string[]
  keyReads: () => number
}

export function world(
  on: On,
  opts: { env?: Record<string, string>; router?: Router; seed?: Record<string, unknown>; now?: number; window?: number; storeFails?: boolean; compactUsage?: ModelUsage; registered?: string[]; keysFail?: boolean; onGet?: (key: string, store: Map<string, unknown>) => void } = {},
): World {
  const sent: Sent[] = []
  const status: string[] = []
  const store = new Map<string, unknown>(Object.entries(opts.seed ?? {}))
  const clock = mock.clock(on, { now: opts.now ?? 1_000_000 })
  let session = 'S1'
  let usage: TurnUsage | null = USAGE
  let keyReads = 0
  mock.env(on, opts.env ?? {})
  on('store.get', (_$, e) => {
    const key = (e as { key: string }).key
    const value = store.get(key)
    opts.onGet?.(key, store)
    return { value }
  })
  on('store.set', (_$, e) => {
    if (opts.storeFails) throw new Error('disk full')
    const { key, value } = e as { key: string; value: unknown }
    store.set(key, JSON.parse(JSON.stringify(value)))
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    store.delete((e as { key: string }).key)
    return { value: undefined }
  })
  on('store.keys', () => {
    keyReads++
    if (opts.keysFail) throw new Error('unreadable')
    return { value: [...store.keys()] }
  })
  on('session.start', (_$, e) => ({ cwd: (e as { cwd: string }).cwd }))
  on('tool.register', (_$, e) => {
    const name = (e as { name: string }).name
    opts.registered?.push(name)
    return { value: { tool: `mcp__parallel-powers__${name}` } }
  })
  on('command.register', (_$, e) => ({ value: { command: (e as { name: string }).name } }))
  on('session.id', () => ({ value: session }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: opts.window ?? 1_000_000 }, rateLimits: [] } }))
  on('ui.status', (_$, e) => {
    status.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined }
  })
  on('turn.step', async function* (_$, e) {
    yield { kind: 'text' as const, index: 0, text: `streamed ${MARKER}` }
    return stepResult(usage, e.turnId, e.index)
  })
  on('session.compact', () => ({
    messages: [{ role: 'user', text: `summary ${MARKER}`, toolUses: [] }],
    usage: opts.compactUsage ?? { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }))
  on('http.fetch', async (_$, e) => {
    const { url, init } = e as { url: string; init?: HttpInit }
    const req: Sent = { method: init?.method ?? 'GET', url, body: String(init?.body ?? ''), headers: init?.headers ?? {}, redirect: init?.redirect }
    sent.push(req)
    const r = (opts.router ?? (() => ({ status: 200, body: {} })))(req)
    if (r === 'throw') throw new Error('network down')
    const text = JSON.stringify(r.body)
    return { value: { status: r.status, ok: r.status >= 200 && r.status < 300, headers: {}, text } }
  })
  return { sent, store, clock, status, keyReads: () => keyReads, setSession: (id) => (session = id), setUsage: (u) => (usage = u) }
}

export async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
}

export async function step($: Engine, agentId?: string, turnId = 't1', index = 0) {
  const chunks: unknown[] = []
  const stream = $.turn.step({ turnId, index, model: 'claude-test-1', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for (;;) {
    const n = await stream.next()
    if (n.done) return { chunks, result: n.value }
    chunks.push(n.value)
  }
}

export function pending(store: Map<string, unknown>) {
  return [...store].filter(([k]) => k.startsWith('pending:') || k.startsWith('unassigned:')).map(([, v]) => v as { record: Record<string, unknown>; session_id: string })
}

export const ENABLED = { enabled: true } as const

export async function compact($: Engine) {
  return $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: `q ${MARKER}`, toolUses: [] }] } as never)
}

export async function usageCommand($: Engine) {
  return JSON.stringify(await $.command.run({ command: 'parallelhours-usage', args: '' } as never))
}

export const LINK_TOOL = 'mcp__parallel-powers__parallelhours_usage_link'
export const UNLINK_TOOL = 'mcp__parallel-powers__parallelhours_usage_unlink'

export async function link($: Engine, timer_id: string) {
  return $.tool.run({ tool: LINK_TOOL, tool_use_id: `u-${timer_id}`, timer_id } as never)
}

export async function unlink($: Engine, timer_id: string, stopped_at: string) {
  return $.tool.run({ tool: UNLINK_TOOL, tool_use_id: `s-${timer_id}`, timer_id, stopped_at } as never)
}

export function links(store: Map<string, unknown>) {
  return [...store].filter(([k]) => k.startsWith('link:')).map(([, v]) => v as { session_id: string; timer_id: string; linked_at: number; stopped_at?: number })
}
