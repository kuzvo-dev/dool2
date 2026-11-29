# 0053. v2's instructions live in prompt files; progress is one in-place line

- Status: Accepted
- Date: 2026-11-29
- Related: [0040 instructions as files](0040-instructions-as-files.md), [0029 language and region](0029-language-and-region.md),
  [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0050 context and prompt cache](0050-context-and-prompt-cache.md),
  [docs/persona.md](../persona.md)

## Context

The v2 engine's system prompt was an English constant in `packages/engine/src/prompt.ts` with no persona: nothing
told Dool2 to answer in Korean, in the 해요체 voice, result first, or to turn serious around money (docs/persona.md).
v1 kept its instructions in `prompts/` files (0040) so the copy could be reviewed as data. The engine ships inside an
esbuild bundle (the desktop app), so it cannot read files at run time, and the Hangul guard (0029) keeps Korean out of
code.

Progress was shown by replaying the whole transcript at turn end; 0049 made events live, but there was no word for
"double-checking before I finish" or "something is left, carrying on" from the finish check (0052).

## Decision

1. **Prompt files.** `prompts/base.md` holds the small base rules (who Dool2 is, the few tools, safety at the gate,
   numbers come from a source) in English; `prompts/persona.md` holds the Korean voice from docs/persona.md: 해요체,
   2–4 sentences, result first, short progress lines, honesty when blocked, serious and explicit before money or
   contact. The persona answers in the person's language when they write in another.
2. **Built, not read.** `scripts/gen-prompts.mjs` turns the files into `packages/engine/src/prompt-files.gen.ts`, with
   every non-ASCII character as a `\u` escape, so the code holds no Hangul and the Hangul guard needs no exception.
   `pnpm lint` and an engine test fail when the generated module is out of date.
3. **Part of the cached prefix.** The base rules and the persona are the start of the stable, cacheable prefix (0050).
4. **One progress line.** The engine streams live-only `status` items (`thinking`, `checking`, `continuing`,
   `compacting`) that never enter the transcript. Clients word them from their own locale files (the desktop adds
   them to its in-place work line, in Korean and English); tool steps keep coming from the tool calls.

## Why

- Files keep the copy reviewable by people who do not read TypeScript, and the escaped module keeps the bundle
  self-contained.
- Status as a phase, not text, keeps user copy in locale files (0029) and lets each client choose how to show it.
- Other options: reading the files at run time (breaks the bundle), or a Korean string in code with a guard
  exception (weakens 0029 for a whole directory).

## Consequences

- Prompt changes are a file edit plus `node scripts/gen-prompts.mjs`.
- The persona is short on purpose; new rules go to tools and results first (0045).
- The phone's work line (legacy-phone) does not show the new phases yet.
