# 0059. Matched site skills ride with the message; the system prompt stays the same for a segment

- Status: Accepted
- Date: 2026-11-29
- Related: v1's 0032 (pinned instructions, on `main`), [0050 context and prompt cache](0050-context-and-prompt-cache.md),
  [0054 resident Claude brain](0054-resident-claude-brain.md), [0058 daemon skill library](0058-daemon-skill-library.md)

## Context

The engine appended the SKILL.md text of the matched skills to the system prompt, after the cache breakpoint. Once
the daemon loaded real skills (ADR 0058), that text changed whenever the person moved to another site. Two costs:

- The resident Claude program (ADR 0054) is keyed on its system prompt, so each change ended the program and started
  it again with `--resume`: the start-up cost and a cold cache for the whole conversation.
- Any brain reads the request from the start. A changed system prompt breaks the cached prefix from that point, so
  the whole conversation after it is read again at full price.

v1 met the same problem with what Dool2 remembers and which services are connected: instructions are pinned per
segment, and a change rides on the next message as a note (v1 ADR 0032).

## Decision

1. **The system prompt is only the stable prefix**: base rules, persona and pinned instructions. It is byte-identical
   for every message of a segment, whichever skill matched.
2. **Matched skills are one note**, `[Site notes for this message: ...]` followed by the `## Skill:` sections,
   that goes into the transcript as its own user entry **right after** the person's message. The note says it
   replaces site notes given with earlier messages. The skills still raise gate tiers (`risk.json`) and expose
   `skills.<id>.<fn>` for the turn, as before.
3. **Earlier notes stay where they were given.** The daemon remembers the note each message carried and puts it back
   in the history after that message on later turns. So every request starts the same way the previous one did. A
   brain that keeps its own conversation (the resident program) reads each note once, in order, and a note
   identical to the last one given is not sent again.

## Why

- Measured in `apps/agentd/src/prompt-cache.test.ts`, against a fake brain that caches like a provider (the longest
  unchanged start of the request is a cache read), over five messages that move between two shops. The values are
  the engine's `cacheHitRate` for messages 2 to 5:
  - Skills in the system prompt: 0.66, 0.23, 0.80, 0.15.
  - Skills with the message: 0.66, 0.58, 0.83, 0.74.
  A site change goes from re-reading the whole conversation to reading only the new note.
- Pinning the segment's skill set instead was considered. A skill for a site the person opens later in the
  conversation would then be missing until the next segment, and the brain would read site tips for sites it left.
  A note per message keeps the right tips in front of the brain, and the prefix stable.

## Consequences

- A note is a user entry with no assistant reply between it and the message. Every brain in the repo accepts that.
  The resident program gets the message and its note as one stdin message.
- The skill text a turn used is now in `TurnResult.skillNote` (and `SendResult.skillNote`), not in `system`.
- The note memory is per daemon session and small (200 messages). After a restart, the first turn of a conversation
  sends its note again.
