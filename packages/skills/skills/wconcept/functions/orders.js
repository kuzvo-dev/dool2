/**
 * 주문·배송 확인: 로그인(연결)해야 된다. W컨셉 마이페이지를 열어 '주문/배송 조회'에서 최근 주문의 주문일·브랜드·상품·옵션(사이즈)·결제 금액·지금 상태(결제 완료·상품 준비·배송 중·배송 완료·취소/교환/반품)를 읽어 정리한다. '가방 언제 와?'에 먼저 쓴다. 쿠폰·적립금을 물으면 같은 마이페이지의 쿠폰·적립금 숫자도 함께 읽는다.
 * @draft converted from v1 skills/wconcept/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 * @param {boolean} [args.with_benefits] 쿠폰·적립금도 함께 볼지 (예: '이 코트에 쓸 쿠폰 있어?'면 true)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3,"with_benefits":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.wconcept.co.kr/MyPage", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "이메일 아이디|비밀번호 찾기|주문/배송|주문배송")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "이메일 아이디를 @까지|비밀번호 찾기|카카오로 시작하기")) return kit.stop("W컨셉에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("W컨셉 마이페이지예요. '주문/배송 조회'를 열어 최근 주문 {{count}}건까지 주문일·브랜드·상품 이름·옵션(사이즈·색상)·결제 금액·지금 상태(결제 완료·상품 준비 중·배송 중·배송 완료·취소/교환/반품)를 읽어 짧게 정리해요. 배송 중인 주문은 '배송 조회'로 택배사와 마지막 단계만 읽어요. with_benefits가 {{with_benefits}}이면(true) 쿠폰 목록(이름·할인·최소 금액·쓸 수 있는 브랜드·마감일)과 적립금도 읽어요. 구매 확정·취소·교환·반품·리뷰 쓰기·쿠폰 받기 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
