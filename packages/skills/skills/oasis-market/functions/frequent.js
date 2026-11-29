/**
 * 자주 사는 상품: 오아시스마켓 '자주구매' 목록을 열어 자주 산 상품의 이름·가격·지금 살 수 있는지(품절 여부)를 읽어 정리한다. 로그인(연결)해야 된다. '늘 사던 걸로 담아 줘'에서 무엇을 담을지 먼저 사용자에게 보여 줄 때 쓴다. 담고 주문하려면 oasis_market_prepare_order로 하나씩 이어 간다.
 * @draft converted from v1 skills/oasis-market/tools.json "frequent" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 몇 개까지 (기본 10)
 */
async function frequent(args = {}) {
  const s = kit.scope(args, {"count":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oasis.co.kr/myPage/frequencyList", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 재발급")) return kit.stop("오아시스마켓에 로그인해야 자주 산 상품을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("오아시스마켓 자주구매 목록이에요. 상품 {{count}}개까지 이름·가격·품절 여부를 읽고, 상품 번호는 링크 주소(/product/detail/숫자)에서 읽어 함께 정리해요. 장바구니 담기 버튼은 아직 누르지 않아요. 사용자가 고르면 oasis_market_prepare_order에 상품 번호를 넘겨요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
