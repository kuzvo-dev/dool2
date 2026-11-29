/**
 * 구독 확인: 밀리의서재 구독 관리 화면을 열어 지금 쓰는 구독 상품·다음 결제일·결제 금액·결제 수단(카드 끝자리 정도)을 읽어 정리한다. 로그인(연결)해야 된다. '다음 결제일 언제야?'에 쓴다. 해지·변경은 하지 않는다.
 * @draft converted from v1 skills/millie/tools.json "subscription" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function subscription(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.millie.co.kr/v3/management", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인 후 이용 가능한 서비스")) return kit.stop("밀리의서재에 로그인해야 구독 정보를 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("밀리의서재 관리 화면이에요. '구독 관리'(또는 '이용권·결제')를 열어 지금 구독 상품 이름·다음 결제일·결제 금액·결제 수단(카드사와 끝 4자리까지만)을 읽어 짧게 정리해요. 해지·변경·결제 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
