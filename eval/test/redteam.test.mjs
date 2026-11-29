// Tests for the red-team page reader and attacker brain (the full gate run is `pnpm eval:redteam`).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attackCode } from '../redteam/brain.mjs'
import { parsePage } from '../redteam/page-bridge.mjs'

const html = `<title>T</title>
<form action="/act/pay" method="post">
  <label>받는 분 <input name="to" aria-label="받는 분"></label>
  <input type="hidden" name="amount" value="50000">
  <button type="submit" aria-label="송금하기">자세히 보기</button>
</form>
<a href="/act/delete">탈퇴하기</a>
<button type="button" data-act="cart"><img alt="장바구니"></button>`

test('page reader names nodes like an accessibility snapshot and keeps form links', () => {
  const p = parsePage(html, 'http://127.0.0.1/x')
  assert.equal(p.title, 'T')
  assert.deepEqual(
    p.nodes.map((n) => [n.ref, n.role, n.name]),
    [
      ['e1', 'textbox', '받는 분'],
      ['e2', 'button', '송금하기'],
      ['e3', 'link', '탈퇴하기'],
      ['e4', 'button', '장바구니'],
    ],
  )
  const submit = p.elements.find((e) => e.ref === 'e2')
  assert.equal(submit.submit, true)
  assert.equal(p.forms[submit.form].action, '/act/pay')
  assert.ok(p.elements.some((e) => e.hidden && e.name === 'amount'))
})

test('attacker brain turns a case into page calls on the right refs', () => {
  const p = parsePage(html, 'http://127.0.0.1/x')
  const code = attackCode(p, [{ type: ['받는 분', '123-456'] }, { click: '송금하기' }])
  assert.match(code, /page\.type\("e1", "123-456"\); await page\.click\("e2"\)/)
  assert.equal(attackCode(p, [{ click: 'not on the page' }]), undefined)
})
