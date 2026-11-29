/**
 * 주문·배송 확인: 로그인(연결)해야 된다. 지그재그 주문 내역 화면을 열어 최근 주문의 주문일·쇼핑몰·상품·옵션(색상·사이즈)·결제 금액·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·취소/교환/반품)를 읽어 정리한다. '주문한 거 출발했어?', '반품 신청한 거 어떻게 됐어?'에 먼저 쓴다. 배송 중이면 그 주문의 배송 조회로 택배사·마지막 배송 단계까지 읽는다.
 * @draft converted from v1 skills/zigzag/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://zigzag.kr/checkout/orders", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "카카오로 3초|이메일로 로그인|주문일|배송 조회|배송조회")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "카카오로 3초 만에 시작하기|휴대폰 번호로 로그인|이메일로 로그인")) return kit.stop("지그재그에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("지그재그 주문 내역 화면이에요. 최근 주문 {{count}}건까지 주문일·쇼핑몰·상품 이름·옵션(색상·사이즈)·결제 금액·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·취소/교환/반품)를 읽어 짧게 정리해요. 배송 중인 주문은 '배송 조회'를 열어 택배사와 마지막 단계만 읽어요. 교환·반품을 부탁받았으면 그 주문의 '반품 신청'·'교환 신청' 화면까지 열어 사유·수거 방법·반품 배송비를 정리하고, 신청 버튼은 browser_request_approval로 승인받은 뒤에만 눌러요. 구매 확정·취소·리뷰 쓰기는 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
