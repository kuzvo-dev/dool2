/**
 * 주문·배송 확인: 알라딘 주문 내역 화면을 열어 최근 주문의 주문일·책 제목·결제 금액·지금 상태(출고 준비·출고 완료·배송 중·배송 완료)와 도착 예정을 읽어 정리한다. 로그인(연결)해야 된다. '주문한 책 출고됐어?'에 쓴다.
 * @draft converted from v1 skills/aladin/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.aladin.co.kr/account/wmaininfo.aspx?pType=OrderList", s))
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "비회원 주문 조회|E-Mail 저장|아이디 찾기")) return kit.stop("알라딘에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("알라딘 주문 내역 화면이에요(주문 목록이 안 보이면 '주문조회'를 눌러요). 최근 주문 {{count}}건까지 주문일·책 제목(여러 권이면 대표 1권 외 몇 권)·결제 금액·지금 상태(결제 완료·출고 준비·출고 완료·배송 중·배송 완료)·도착 예정을 읽어 짧게 정리해요. 중고 판매자 주문은 판매자 발송 상태로 따로 말해요. 취소·반품 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
