/**
 * 주문·배송 확인: 오아시스마켓 주문/배송조회 화면을 열어 최근 주문의 주문일·상품·결제 금액·배송 상태(새벽배송 도착 예정 포함)를 읽어 정리한다. 로그인(연결)해야 된다. '어제 주문한 거 언제 와?'에 쓴다.
 * @draft converted from v1 skills/oasis-market/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oasis.co.kr/myPage/orderList", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 재발급")) return kit.stop("오아시스마켓에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("오아시스마켓 주문/배송조회 화면이에요. 최근 주문 {{count}}건까지 주문일·대표 상품과 개수·결제 금액·지금 상태(주문 접수·상품 준비·배송 중·배송 완료)와 도착 예정을 읽어 짧게 정리해요. 취소·반품·재구매 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
