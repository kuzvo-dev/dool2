/**
 * 이용권 확인: 로그인해야 된다. 멜론에서 쓰고 있는 이용권 이름·다음 결제일·결제 금액·결제 수단(끝자리만)을 확인한다. '다음 결제일이랑 금액 알려 줘'에 쓴다. 해지·변경은 하지 않는다(사용자가 원하면 화면만 안내).
 * @draft converted from v1 skills/melon/tools.json "membership" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function membership(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.melon.com/commerce/mypage/product/web/producthistory_listCurUserProdView.htm", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "멜론아이디 로그인|카카오계정 로그인|접속이 지연되고")) return kit.stop("멜론 로그인이 필요해요. 연결하면 이용권과 다음 결제일을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("멜론 '이용 중인 이용권' 화면이에요. 로그인했는데도 '접속이 지연' 화면이면 상단 '마이 영역 > 이용권 내역'으로 들어가요. 지금 쓰는 이용권 이름, 이용 기간, 다음 결제일, 결제 금액, 결제 수단(카드 번호는 끝 4자리만)을 읽어 짧게 정리해요. 해지·변경 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
