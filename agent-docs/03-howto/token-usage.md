---
created: 2026-12-03
updated: 2026-12-03
labels: [howto, tokens, privacy, claude-code]
description: Turn Claude Code token usage reporting to Parallel Hours on or off, and what it records.
tags: [howto, tokens, usage, privacy, mod]
audience: [developers, operators, agents]
status: active
version: 1.0.0
copyright: "Copyright (c) 2026 Parallel Hours LLC"
license: "PolyForm Noncommercial 1.0.0"
---

# Report token usage to Parallel Hours (Claude Code)

From v1.5.0, parallel-powers can send the token counts of your Claude Code work to the Parallel Hours timer you're working against. It replaces the token hooks that v1.4.8 turned off ([#19](https://github.com/parallelhours/powers/issues/19)). It's **off by default**.

It works in Claude Code v2.1.287 or later (v2.1.286 in the Desktop app): in the terminal, the Desktop app's Code tab, VS Code and `claude -p`. Codex and OpenCode don't report token usage yet.

> **Note:** Your Parallel Hours server must support usage events. Until it does, records wait on your computer and `/parallelhours-usage` says so.

## Turn it on

1. **Set your token.** If `TKPI_PAT` is set in your environment, that's used. Otherwise, open `/plugin`, choose **parallel-powers**, and enter **Parallel Hours token**. Claude Code keeps it in your system keychain, not in your settings file.
2. **Turn on Send token usage** for parallel-powers in `/plugin`.
3. **Start a new session**, then start work with `/parallel-powers:session-start`. That links this Claude Code session to the timer it starts.

To use a server other than `https://parallelhours.io`, set `TKPI_BASE_URL`, or **Parallel Hours URL** in `/plugin`. Plain `http` is only accepted for `localhost`.

## Check it

Run `/parallelhours-usage`. It shows whether reporting is on, where the token comes from, how many requests were recorded, sent, waiting, unavailable or unassigned, failed sends, conflicts, and the last send. A short line appears in the status bar only when something is wrong, such as a session that isn't linked to a timer, or Parallel Hours being unreachable.

## Turn it off

Turn off **Send token usage** in `/plugin`. Nothing more is recorded or sent. Records already waiting stay on your computer. If you turn it on again, any older than your server accepts (at most 30 days) are dropped and counted as unavailable.

## What's recorded

For each model request in a linked session, and nothing else:

- the time it finished, the model, and whether it came from the main conversation, a subagent, or compaction
- input, output, cache read and cache write token counts (cache writes split by 5-minute and 1-hour lifetime)
- the context window size, for main conversation requests

There are **no prompts, answers, file contents, tool calls or commands** in a record. They're sent after the timer stops, to that timer only, each once. If you stop the timer somewhere else, such as on the Parallel Hours website, or close Claude Code without `session-end`, they're sent within about 15 minutes of the next Claude Code session with reporting on.

## What isn't counted

- **Work outside a linked timer.** Requests before `session-start`, after `session-end`, or in a session started without it, are **unassigned**. They're never sent to another timer. They're kept on your computer for 7 days, then only daily totals are kept.
- **Interrupted requests.** If you press Esc during a reply, Claude Code doesn't report that request's tokens, so it's counted as unavailable.
- **Claude Code's own background requests**, such as session titles, prompt suggestions and auto mode's checks. They aren't work on your project.
- **Compaction** is sent, but labeled separately, as project-adjacent rather than project work.

## Missing counts are unavailable, not zero

If Parallel Hours shows 0 tokens for a session that wasn't linked, was recorded before v1.5.0, or was interrupted, read it as unavailable, not zero.

## Troubleshooting

| `/parallelhours-usage` says | Do this |
|---|---|
| off | Turn on **Send token usage** in `/plugin` |
| No Parallel Hours token | Set `TKPI_PAT`, or the token in `/plugin` |
| not linked to a timer | Start work with `/parallel-powers:session-start` |
| server doesn't accept usage events yet | Wait for your Parallel Hours server to be updated; records wait |
| different Parallel Hours account | The token changed; records made under the old one are held, not sent |
| must use HTTPS | Fix the URL in `TKPI_BASE_URL` or `/plugin` |

The mod doesn't run when hooks are turned off (`disableAllHooks`), in `--bare` or safe mode, or where an organization allows only managed hooks or mods.
