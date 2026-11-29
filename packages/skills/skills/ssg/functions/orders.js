/**
 * 주문·배송 확인: SSG닷컴 주문·배송 조회 화면을 열어 최근 주문의 주문일·상품·결제 금액·배송 상태·받는 날짜와 시간대(쓱배송 시간 지정)를 읽어 정리한다. 로그인(연결)해야 된다. '장 본 거 언제 와?', '지난주 장 본 거 그대로'처럼 지난 주문을 알아야 할 때 먼저 쓴다.
 * @draft converted from v1 skills/ssg/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://pay.ssg.com/myssg/orderInfo.ssg", s))
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 재설정")) return kit.stop("SSG닷컴에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("SSG닷컴 주문·배송 조회 화면이에요. 최근 주문 {{count}}건까지 주문일·대표 상품과 개수·결제 금액·지금 상태(결제 완료·상품 준비·배송 중·배송 완료)·받는 날짜와 시간대를 읽어 짧게 정리해요. 상품이 접혀 있으면 '상세보기'를 열어 읽기만 해요. 취소·반품·재구매 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
