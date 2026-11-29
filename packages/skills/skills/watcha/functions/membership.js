/**
 * 구독권 확인: 로그인해야 된다. 왓챠 설정에서 지금 구독권 이름·다음 결제일·결제 금액·결제 수단(끝자리만)을 확인한다. 해지는 watcha_cancel.
 * @draft converted from v1 skills/watcha/tools.json "membership" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function membership(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://watcha.com/ko/settings", s))
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인/가입 방법을 선택해 주세요")) return kit.stop("왓챠 로그인이 필요해요. 연결하면 구독권과 다음 결제일을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("왓챠 설정 화면이에요. '구독 정보'(또는 '이용권·결제')를 열어 지금 구독권 이름, 다음 결제일, 결제 금액, 결제 수단(카드 번호는 끝 4자리만)을 읽어 짧게 정리해요. 해지·변경 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
