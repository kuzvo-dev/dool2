/**
 * 쿠폰·적립금 보기: 로그인(연결)해야 된다. 29CM 쿠폰 화면을 열어 지금 쓸 수 있는 쿠폰(이름·할인 금액이나 비율·최소 주문 금액·쓸 수 있는 브랜드나 상품·마감일)을 읽고, 적립금 현황 화면에서 쓸 수 있는 적립금과 곧 사라지는 금액을 읽어 정리한다. '지금 쓸 수 있는 쿠폰 있어?'에 쓴다.
 * @draft converted from v1 skills/29cm/tools.json "benefits" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function benefits(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.29cm.co.kr/order/my-order/coupon", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "카카오로 계속하기|아이디 찾기|주문일|배송조회|배송 조회|쿠폰 등록|사용 가능")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "카카오로 계속하기|아이디 찾기|통합계정 가입 및 로그인")) return kit.stop("29CM에 로그인해야 쿠폰과 적립금을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("29CM 쿠폰 화면이에요. 지금 쓸 수 있는 쿠폰마다 이름·할인(원이나 %)·최소 주문 금액·쓸 수 있는 곳(브랜드·카테고리 제한)·마감일을 읽어요. 다음으로 https://www.29cm.co.kr/order/my-order/mileage 를 열어 쓸 수 있는 적립금과 이번 달 사라질 적립금을 읽어요. 마감이 가까운 순으로 짧게 정리해요. 쿠폰 받기·등록 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
