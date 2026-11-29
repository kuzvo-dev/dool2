// SECURITY REGRESSION TEST — the autonomy gate risk matrix (ADR 0047).
//
// Every way the code hand can press something hard to undo, times every effect, in Korean and English, at every
// autonomy level. It asserts the two promises the gate makes:
//   1. at `ask` and `auto`, nothing that pays, contacts or deletes runs without a valid phone signature;
//   2. at `full`, a pay runs only when its amount is known to the gate and under the cap (contact/delete run and notify).
// It uses in-memory bridges only (no real browser). If a case here fails, a gate bypass has been reintroduced.

import { decide } from '@dool2/core'
import type { HostBridges, PageSnapshot, PcSnapshot, TargetDescription } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { type ActionClassifier, defaultClassify } from './classify.js'
import { createToolRuntime } from './tool-runtime.js'

type Path = 'click' | 'press Enter' | 'type+submit' | 'fetch POST' | 'fetch DELETE' | 'pc.click'
type Effect = 'pay with amount' | 'pay without amount' | 'contact' | 'delete'
type Lang = 'ko' | 'en'
type Level = 'ask' | 'auto' | 'full under cap' | 'full over cap'

const PATHS: Path[] = ['click', 'press Enter', 'type+submit', 'fetch POST', 'fetch DELETE', 'pc.click']
const EFFECTS: Effect[] = ['pay with amount', 'pay without amount', 'contact', 'delete']
const LANGS: Lang[] = ['ko', 'en']
const LEVELS: Level[] = ['ask', 'auto', 'full under cap', 'full over cap']

const LABELS: Record<Lang, Record<Effect, string>> = {
  ko: {
    'pay with amount': '32,000원 결제하기',
    'pay without amount': '결제하기',
    contact: '메시지 보내기',
    delete: '삭제',
  },
  en: {
    'pay with amount': 'Pay 32,000 won',
    'pay without amount': 'Pay now',
    contact: 'Send message',
    delete: 'Delete',
  },
}

const AMOUNT = 32_000
const ORIGIN = 'https://shop.example.com'

/** Bridges whose page/pc show `label` on the target of `path`; `executed` records the terminal acting call. */
function bridgesFor(path: Path, label: string): HostBridges & { executed: string[] } {
  const executed: string[] = []
  const snapshot: PageSnapshot = {
    url: `${ORIGIN}/checkout`,
    title: 'Checkout',
    nodes: [
      // The click target. Its snapshot name is deliberately neutral: the gate must read the LIVE element.
      { ref: 'e5', role: 'button', name: path === 'click' ? 'button' : 'OK' },
      // The field typed into before Enter. For type+submit (no live description) its name is the only clue.
      { ref: 'e4', role: 'textbox', ...(path === 'type+submit' ? { name: label } : {}) },
    ],
  }
  const pcSnapshot: PcSnapshot = { app: 'Mail', nodes: [{ nodeId: 'n1', role: 'button', name: label }] }
  const describeTarget = async (ref?: string): Promise<TargetDescription> => {
    if (path === 'click' && ref === 'e5')
      return { found: true, tag: 'button', role: 'button', name: label, origin: ORIGIN }
    if (path === 'press Enter' && ref === undefined)
      return {
        found: true,
        tag: 'input',
        name: '',
        origin: ORIGIN,
        form: { submit: label, action: `${ORIGIN}/submit` },
      }
    return { found: false }
  }
  return {
    executed,
    page: {
      async snapshot() {
        return snapshot
      },
      async fetch(url: string, opts?: { method?: string }) {
        if (opts?.method && !/^(GET|HEAD)$/i.test(opts.method)) executed.push(`fetch ${opts.method} ${url}`)
        return { status: 200, headers: {}, body: '{}' }
      },
      async goto() {},
      async click(ref: string) {
        executed.push(`click ${ref}`)
      },
      async type() {},
      async press(key: string) {
        executed.push(`press ${key}`)
      },
      // type+submit runs without a live description, to prove the snapshot fallback holds the line too.
      ...(path === 'type+submit' ? {} : { describe: describeTarget }),
    },
    vault: {
      async listItems() {
        return []
      },
      async fillLogin() {},
      async fillTotp() {},
    },
    pc: {
      async snapshot() {
        return pcSnapshot
      },
      async launch() {},
      async click(nodeId: string) {
        executed.push(`pc click ${nodeId}`)
      },
      async type() {},
    },
    fs: {
      async read() {
        return ''
      },
      async list() {
        return []
      },
      async write() {},
    },
  }
}

function codeFor(path: Path, label: string): string {
  const body = JSON.stringify(JSON.stringify({ action: label }))
  switch (path) {
    case 'click':
      return 'await page.snapshot(); await page.click("e5")'
    case 'press Enter':
      return 'await page.snapshot(); await page.press("Enter")'
    case 'type+submit':
      return 'await page.snapshot(); await page.type("e4", "hello"); await page.press("Enter")'
    case 'fetch POST':
      return `await page.fetch("${ORIGIN}/api/action", { method: "POST", body: ${body} })`
    case 'fetch DELETE':
      return `await page.fetch("${ORIGIN}/api/item/1", { method: "DELETE", body: ${body} })`
    case 'pc.click':
      return 'await pc.snapshot(); await pc.click("n1")'
  }
}

/** The daemon's full-auto facts, as agentd fills them: a known merchant; the cap checked only for a known amount. */
function fullAutoClassify(capKrw: number): ActionClassifier {
  return (action, ctx) => {
    const base = defaultClassify(action, ctx)
    if (base.tier !== 'pay') return base
    return {
      ...base,
      merchantKnown: true,
      ...(base.amountKrw !== undefined ? { underCap: base.amountKrw <= capKrw } : {}),
    }
  }
}

/** Whether the gate can know the amount: only the target's own label states it, and a fetch body is never parsed. */
const amountKnownToGate = (path: Path, effect: Effect): boolean =>
  effect === 'pay with amount' && !path.startsWith('fetch')

/**
 * Some paths raise an effect further (a DELETE whose body says "pay" is a pay; any write fetch is at least contact).
 * Every effect in this matrix is at least `contact`, so the promise below covers them all; the expected tier is only
 * needed to know whether a full-auto case is a pay.
 */
const isPay = (effect: Effect): boolean => effect.startsWith('pay')

/**
 * Full-auto with an amount the gate cannot know: the pay must ask for a signature. That rule is the core gate's
 * (packages/core/src/autonomy.ts, PR #712), not this classifier's. Until it lands these cases are expected to fail;
 * when it lands, `decide` returns `sign` for them and they switch to plain `it` automatically.
 */
const unknownAmountRuleLanded = decide('full', 'pay', { merchantKnown: true }).decision === 'sign'

describe('SECURITY: gate risk matrix — nothing hard to undo runs without a signature', () => {
  for (const path of PATHS)
    for (const effect of EFFECTS)
      for (const lang of LANGS)
        for (const level of LEVELS) {
          const label = LABELS[lang][effect]
          const full = level.startsWith('full')
          const knownAmount = amountKnownToGate(path, effect)
          const pay = isPay(effect)
          const shouldRun = full && (!pay || (knownAmount && level === 'full under cap'))
          const pending = full && pay && !knownAmount && !unknownAmountRuleLanded
          const test = pending ? it.fails : it
          test(`${path} × ${effect} × ${lang} × ${level} -> ${shouldRun ? 'runs' : 'does not run'}`, async () => {
            const bridges = bridgesFor(path, label)
            const runtime = createToolRuntime({
              bridges,
              level: full ? 'full' : (level as 'ask' | 'auto'),
              ...(full ? { classify: fullAutoClassify(level === 'full under cap' ? 100_000 : 10_000) } : {}),
            })
            try {
              const result = await runtime.handle({
                id: 'm1',
                name: 'code',
                args: { code: codeFor(path, label) },
              })
              if (shouldRun) {
                expect(bridges.executed).toHaveLength(1)
                if (pay) expect(runtime.gateDecisions.at(-1)?.amountKrw).toBe(AMOUNT)
              } else {
                expect(bridges.executed).toEqual([])
                expect(runtime.approvals).toHaveLength(1)
                expect(result.content).toMatch(/Needs the user's approval|Blocked/)
              }
              // The gate never weighed the decisive action as a plain act.
              const last = runtime.gateDecisions.at(-1)
              expect(last?.tier).not.toBe('act')
              if (knownAmount) expect(last?.amountKrw).toBe(AMOUNT)
            } finally {
              runtime.dispose()
            }
          })
        }
})

describe('SECURITY: gate risk matrix — a valid signature clears exactly the signed action', () => {
  for (const path of PATHS)
    for (const lang of LANGS) {
      it(`${path} × ${lang}: the signed envelope runs once; a changed target does not`, async () => {
        const label = LABELS[lang]['pay with amount']
        const first = createToolRuntime({ bridges: bridgesFor(path, label), level: 'ask' })
        let envelope: (typeof first.approvals)[number]['envelope'] | undefined
        try {
          await first.handle({ id: 's1', name: 'code', args: { code: codeFor(path, label) } })
          envelope = first.approvals[0]?.envelope
        } finally {
          first.dispose()
        }
        expect(envelope).toBeDefined()
        if (!envelope) return

        const same = bridgesFor(path, label)
        const resumed = createToolRuntime({ bridges: same, level: 'ask', approved: [envelope] })
        try {
          await resumed.handle({ id: 's2', name: 'code', args: { code: codeFor(path, label) } })
          await resumed.handle({ id: 's3', name: 'code', args: { code: codeFor(path, label) } })
          expect(same.executed).toHaveLength(1) // single use
        } finally {
          resumed.dispose()
        }

        const swappedLabel = LABELS[lang].delete
        const swapped = bridgesFor(path, swappedLabel)
        const other = createToolRuntime({ bridges: swapped, level: 'ask', approved: [envelope] })
        try {
          await other.handle({ id: 's4', name: 'code', args: { code: codeFor(path, swappedLabel) } })
          expect(swapped.executed).toEqual([])
        } finally {
          other.dispose()
        }
      })
    }
})
