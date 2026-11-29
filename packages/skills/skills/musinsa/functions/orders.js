/**
 * 주문·배송 확인: 로그인(연결)해야 된다. 무신사 주문 내역 화면을 열어 최근 주문의 주문일·브랜드·상품·옵션(사이즈)·결제 금액·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·교환/반품 진행)를 읽어 정리한다. '운동화 언제 와?', '교환 신청한 거 어떻게 됐어?'에 먼저 쓴다. 배송 중이면 화면의 '배송 조회'로 택배사·운송장 상태까지 읽는다.
 * @draft converted from v1 skills/musinsa/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.musinsa.com/order/order-list", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "아이디|비밀번호|간편 로그인|주문일|배송 조회|배송조회")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "아이디|비밀번호|간편 로그인|로그인/회원가입")) return kit.stop("무신사에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("무신사 주문 내역 화면이에요. 최근 주문 {{count}}건까지 주문일·브랜드·상품 이름·옵션(사이즈·색상)·결제 금액·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·교환/반품 진행)를 읽어 짧게 정리해요. 배송 중인 주문은 '배송 조회'를 열어 택배사와 마지막 배송 단계만 읽어요. 구매 확정·주문 취소·교환·반품·후기 쓰기 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
