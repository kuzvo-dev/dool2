import type { ToolCall } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { parseSkillFunction, parseSkillRisk } from '@dool2/skill-sdk'
import { describe, expect, it } from 'vitest'
import { runTurn } from './engine.js'
import type { EngineSkill } from './prompt.js'
import { scriptedBrain } from './scripted-brain.js'

const codeCall = (id: string, code: string): ToolCall => ({ id, name: 'code', args: { code } })

const LOOKUP = `/**
 * Read the sign-in page title.
 * @draft
 */
async function pageTitle(args = {}) {
  await page.goto(kit.fill('https://example.com/{{path}}', kit.scope(args)))
  const screen = await kit.waitFor(page, 'Example')
  return { title: screen.snapshot.title, vaultVisible: typeof vault !== 'undefined' }
}
`
const SIGN_IN = `async function signIn() {
  return await kit.clickText(page, 'Sign in')
}
`

function skill(): EngineSkill {
  const fns = [parseSkillFunction('pageTitle.js', LOOKUP).fn, parseSkillFunction('signIn.js', SIGN_IN).fn]
  const risk = parseSkillRisk({ points: [{ effect: 'pay', text: '^Sign in$', on: 'example.com/*' }] }).risk
  return {
    meta: { id: 'example', name: 'Example', autoInject: { url: ['example.com/*'] } },
    body: 'Example site tips.',
    functions: fns.flatMap((f) => (f ? [f] : [])),
    ...(risk ? { risk } : {}),
    block: { minIntervalSec: 60 },
  }
}

describe('skill functions in the code hand', () => {
  it('exposes the matched skill functions over the page bridge, and lists them in the prompt', async () => {
    const bridges = makeFakeBridges()
    const brain = scriptedBrain([
      [
        { kind: 'tool_call', call: codeCall('c1', 'await skills.example.pageTitle({ path: "login" })') },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])
    const result = await runTurn(
      { brain, bridges, skills: [skill()] },
      { message: 'hi', url: 'https://example.com/login' },
    )
    expect(result.skillNote).toContain('skills.example.pageTitle(args)')
    expect(result.skillNote).toContain('[draft: untested')
    expect(result.skillNote).toContain('leave 60s between lookups')
    expect(bridges.calls).toContain('page.goto:https://example.com/login')
    const out = result.transcript.find((t) => t.kind === 'tool_result')
    expect(out && 'result' in out ? out.result.content : '').toContain('"vaultVisible":false')
    // The goto went through the gate like any acting call.
    expect(result.gateDecisions.map((d) => d.label)).toContain('goto https://example.com/login')
  })

  it('does not inject functions of a skill that did not match', async () => {
    const bridges = makeFakeBridges()
    const brain = scriptedBrain([
      [
        { kind: 'tool_call', call: codeCall('c1', 'typeof skills') },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])
    const result = await runTurn(
      { brain, bridges, skills: [skill()] },
      { message: 'hi', url: 'https://other.example/' },
    )
    const out = result.transcript.find((t) => t.kind === 'tool_result')
    expect(out && 'result' in out ? out.result.content : '').toContain('undefined')
  })

  it("raises a skill function's click to pay with the skill's risk point, so it needs a signature", async () => {
    const bridges = makeFakeBridges()
    const brain = scriptedBrain([
      [
        { kind: 'tool_call', call: codeCall('c1', 'await page.snapshot(); await skills.example.signIn()') },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])
    const result = await runTurn(
      { brain, bridges, skills: [skill()], level: 'ask' },
      { message: 'hi', url: 'https://example.com/login' },
    )
    expect(result.approvals[0]?.tier).toBe('pay')
    expect(bridges.calls).not.toContain('page.click:e2')
  })
})
