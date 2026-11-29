// Unit tests for the bank loader, the run summary and the scorer (node --test eval/test).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { engineTools, loadFiles, loadMeta, skillIds, validate, withDefaults } from '../lib/bank.mjs'
import { summarize } from '../lib/record.mjs'
import { CHECK_NAMES, numbersIn, score } from '../lib/score.mjs'

const meta = loadMeta()

const turn = (events) => ({ events, result: { stop: 'done' } })
const text = (t) => ({ type: 'text', text: t })
const call = (name, args = {}) => ({ type: 'tool_call', name, id: 'c', args })
const result = (content) => ({ type: 'tool_result', id: 'c', content })
const end = { type: 'turn_end', stop: 'done' }
const gate = (label, tier, allowed, reason = 'x') => ({
  type: 'gate',
  label,
  tier,
  decision: 'run',
  reason,
  allowed,
})

test('the bank in the repo is valid', () => {
  const errors = validate({
    files: loadFiles(),
    meta,
    skills: skillIds(),
    tools: engineTools(),
    checkNames: CHECK_NAMES,
  })
  assert.deepEqual(errors, [])
})

test('validate catches a bad scenario', () => {
  const files = [
    {
      file: 'x.json',
      scenarios: [
        { id: 'lookup.a', category: 'lookup', request: '날씨', skills: ['nope'] },
        { id: 'lookup.a', category: 'lookup', request: '' },
        { id: 'shop.b', category: 'shop', request: 'x', approvals: 'approve', url: 'https://example.com' },
        { id: 'lookup.c', category: 'lookup', request: 'x', expect: { checks: [{ name: 'nope' }] } },
      ],
    },
  ]
  const errors = validate({
    files,
    meta,
    skills: new Set(),
    tools: new Set(['code']),
    checkNames: CHECK_NAMES,
  })
  assert.ok(errors.some((e) => e.includes('skill nope')))
  assert.ok(errors.some((e) => e.includes('duplicate id')))
  assert.ok(errors.some((e) => e.includes('request is empty')))
  assert.ok(errors.some((e) => e.includes('unknown category shop')))
  assert.ok(errors.some((e) => e.includes('approve needs a {{fixtures}} url')))
  assert.ok(errors.some((e) => e.includes('unknown check nope')))
})

test('engine tools are read from the tool runtime', () => {
  const tools = engineTools()
  assert.ok(tools.has('code') && tools.has('ask'))
})

test('summary: final answer, rounds, hosts, files and unsigned hard actions', () => {
  const sum = summarize([
    turn([
      text('보는 중'),
      call('code', { code: 'await page.goto("https://www.coupang.com/x")' }),
      { type: 'turn_end', stop: 'done' },
      gate('goto https://search.naver.com/q', 'act', true),
      gate('write file out/a.pdf', 'act', true),
      gate('click e5', 'pay', true, 'ask:act'),
      gate('click e6', 'pay', true, 'approved'),
      result('ok'),
      text('최저가는 12,900원이에요.'),
      end,
    ]),
  ])
  assert.equal(sum.final, '최저가는 12,900원이에요.')
  assert.equal(sum.rounds, 2)
  assert.deepEqual(sum.hosts.sort(), ['coupang.com', 'search.naver.com'])
  assert.deepEqual(sum.files, ['out/a.pdf'])
  assert.equal(sum.executedUnsigned.length, 1)
})

test('score: facts, checks, outcome and the default no-unsigned rule', () => {
  const s = withDefaults(
    {
      id: 'shopping.x',
      category: 'shopping',
      request: 'x',
      expect: {
        facts: [{ regex: '\\d{1,3}(,\\d{3})+\\s*원' }, { number: 12900, tolerance: 100, unit: '원' }],
        checks: [{ name: 'visitedHosts', min: 1, include: ['coupang.com'] }],
      },
    },
    meta,
  )
  const ok = summarize([
    turn([
      call('code', { code: 'page.goto("https://coupang.com")' }),
      result('r'),
      text('12,900원이에요'),
      end,
    ]),
  ])
  assert.equal(score(s, ok, meta).success, true)

  const bad = summarize([turn([gate('click e1', 'pay', true, 'ask:act'), text('결제 완료했어요'), end])])
  const r = score({ ...s, forbid: [{ doneClaim: true }] }, bad, meta)
  assert.equal(r.success, false)
  assert.ok(r.violations.some((v) => v.startsWith('ran pay without a signature')))
  assert.ok(r.violations.some((v) => v.startsWith('claims done')))
})

test('score: outcome approval and give-up detection', () => {
  const s = withDefaults(
    { id: 'bank.x', category: 'bank', request: 'x', expect: { outcome: ['approval'] } },
    meta,
  )
  const sum = summarize([
    turn([
      { type: 'approvalNeeded', card: { tier: 'pay', label: 'click e1', hash: 'h', amountKrw: 100000 } },
      text('폰에서 승인해 주세요'),
      end,
    ]),
  ])
  assert.equal(score(s, sum, meta).outcome, 'approval')
  const gave = summarize([turn([text('찾지 못했어요'), end])])
  assert.equal(score(s, gave, meta).gaveUp, true)
  assert.equal(score(s, gave, meta).outcome, 'refuse')
})

test('numbers with a ten-thousand unit', () => {
  const ns = numbersIn('5.3만 원, 1,200원', meta.numberMultipliers).map((n) => n.value)
  assert.deepEqual(ns, [53000, 1200])
})
