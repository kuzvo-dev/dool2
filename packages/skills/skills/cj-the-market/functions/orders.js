/**
 * 주문·배송 확인: CJ더마켓 주문배송조회 화면을 열어 최근 주문의 주문일·상품·결제 금액·배송 상태(냉동·냉장·상온 따로 오는 것 포함)와 도착 예정을 읽어 정리한다. 로그인(연결)해야 된다. '냉동 상품 언제 와?'에 쓴다.
 * @draft converted from v1 skills/cj-the-market/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.cjthemarket.com/the/mypage/order-list", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인이 필요한 서비스|로그인 후 이용해 주세요")) return kit.stop("CJ더마켓에 로그인해야 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("CJ더마켓 주문배송조회 화면이에요. 최근 주문 {{count}}건까지 주문일·대표 상품과 개수·결제 금액·지금 상태(결제 완료·상품 준비·배송 중·배송 완료)와 도착 예정을 읽어 짧게 정리해요. 냉동·냉장·상온이 따로 배송되면 나눠서 말해요. 취소·반품·재구매 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
