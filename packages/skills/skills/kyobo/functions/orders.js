/**
 * 주문·배송 확인: 교보문고 주문/배송 조회 화면을 열어 최근 주문의 주문일·책 제목·결제 금액·지금 상태(출고 준비·배송 중·배송 완료·바로드림 준비 완료)와 도착 예정을 읽어 정리한다. 로그인(연결)해야 된다. '주문한 책 언제 와?'에 쓴다.
 * @draft converted from v1 skills/kyobo/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://order.kyobobook.co.kr/myroom/member/order-list", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|로그인 상태 유지")) return kit.stop("교보문고에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("교보문고 주문/배송 조회 화면이에요. 최근 주문 {{count}}건까지 주문일·책 제목(여러 권이면 대표 1권 외 몇 권)·결제 금액·지금 상태(결제 완료·출고 준비·배송 중·배송 완료, 바로드림이면 '준비 완료'와 찾아갈 매장)·도착 예정을 읽어 짧게 정리해요. 취소·반품 버튼은 누르지 않아요(취소는 사용자가 원하면 그 주문 화면을 열고 browser_request_approval로 승인받은 뒤에만). 주문 번호·주소·전화번호는 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
