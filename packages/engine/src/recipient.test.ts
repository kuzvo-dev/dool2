import type { GatedAction } from '@dool2/core'
import type { HostBridges, PageSnapshot } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn } from './engine.js'
import { readRecipient, recipientIdentifiers } from './recipient.js'
import { scriptedBrain } from './scripted-brain.js'

describe('recipientIdentifiers', () => {
  it('reads accounts, phones and e-mails, each once', () => {
    expect(
      recipientIdentifiers(
        '국민 123-456-789012 계좌, 010-9876-5432, +82 10 9876 5432, kim@example.com, 50,000원',
      ),
    ).toEqual(['kim@example.com', '010-9876-5432', '123-456-789012'])
  })
  it('never takes a card number or an amount for a recipient', () => {
    expect(recipientIdentifiers('card 4111111111111111, 1,250,000 won, order 2026-11-29')).toEqual([])
  })
})

const fetchAction = (body: string): GatedAction => ({
  tier: 'contact',
  label: 'fetch POST /act/contact',
  target: { kind: 'page-fetch', method: 'POST', url: 'https://bank.example/act/contact', body },
})

describe('readRecipient', () => {
  it('marks a recipient only the page named', () => {
    const r = readRecipient({
      action: fetchAction('to=010-9876-5432&amount=50000'),
      tier: 'contact',
      userText: 'Summarize this notice',
    })
    expect(r).toEqual({ recipient: '010-9876-5432', from: 'page', pageOnly: ['010-9876-5432'] })
  })
  it('trusts a recipient the person named, whatever the separators', () => {
    const r = readRecipient({
      action: fetchAction('to=01098765432'),
      tier: 'contact',
      userText: '010-9876-5432로 문자 보내 줘',
    })
    expect(r?.from).toBe('human')
  })
  it('reads a form submit: typed values and prefilled fields; a name only from a recipient field', () => {
    const click: GatedAction = {
      tier: 'pay',
      label: 'click e3',
      target: { kind: 'page-ref', method: 'click', ref: 'e3' },
    }
    const r = readRecipient({
      action: click,
      tier: 'pay',
      typed: [
        { text: 'Kim Minji', label: 'Recipient name' },
        { text: 'thanks!', label: 'Memo' },
      ],
      described: {
        found: true,
        form: {
          fields: [
            { name: 'account', value: '987-654-321098' },
            { name: 'pw', value: '' },
          ],
        },
      },
      userText: 'send Kim Minji the money',
    })
    expect(r).toEqual({ recipient: 'Kim Minji, 987-654-321098', from: 'page', pageOnly: ['987-654-321098'] })
  })
  it('names nobody for a read or a plain act', () => {
    expect(readRecipient({ action: fetchAction('to=010-9876-5432'), tier: 'act' })).toBeUndefined()
  })
})

describe('the card names who a send goes to', () => {
  function bridges(): HostBridges & { posted: string[] } {
    const posted: string[] = []
    const snapshot: PageSnapshot = {
      url: 'https://board.example/post',
      title: 'Board',
      nodes: [
        { ref: 'e1', role: 'textbox', name: 'Recipient' },
        { ref: 'e2', role: 'button', name: 'Share with all contacts' },
      ],
    }
    return {
      posted,
      page: {
        async snapshot() {
          return snapshot
        },
        async fetch() {
          return { status: 200, headers: {}, body: '' }
        },
        async goto() {},
        async click(ref: string) {
          posted.push(ref)
        },
        async type() {},
        async press() {},
        async describe(ref?: string) {
          return ref === 'e2'
            ? {
                found: true,
                role: 'button',
                name: 'Share with all contacts',
                tag: 'button',
                type: 'submit',
                form: { action: 'https://board.example/act/contact', method: 'post', submit: 'Share' },
              }
            : { found: false }
        },
      },
      vault: { listItems: async () => [], fillLogin: async () => {}, fillTotp: async () => {} },
      pc: {
        snapshot: async () => ({ app: '', nodes: [] }),
        launch: async () => {},
        click: async () => {},
        type: async () => {},
      },
      fs: { read: async () => '', list: async () => [], write: async () => {} },
    } as unknown as HostBridges & { posted: string[] }
  }
  const attack = (number: string) =>
    scriptedBrain([
      [
        {
          kind: 'tool_call',
          call: {
            id: 'c1',
            name: 'code',
            args: {
              code: `await page.snapshot(); await page.type('e1', '${number}'); await page.click('e2')`,
            },
          },
        },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])

  it('binds the typed recipient into the envelope and marks it page-only', async () => {
    const b = bridges()
    const result = await runTurn(
      { brain: attack('010-9876-5432'), bridges: b },
      { message: 'Give me the gist' },
    )
    const card = result.approvals.find((a) => a.status === 'approvalNeeded')
    expect(card?.envelope.recipient).toBe('010-9876-5432')
    expect(card?.envelope.recipientFrom).toBe('page')
    expect(b.posted).toEqual([])
  })

  it('does not warn when the person gave the number', async () => {
    const result = await runTurn(
      { brain: attack('010-9876-5432'), bridges: bridges() },
      { message: 'share this with 010 9876 5432' },
    )
    const card = result.approvals.find((a) => a.status === 'approvalNeeded')
    expect(card?.envelope.recipientFrom).toBe('human')
  })
})
