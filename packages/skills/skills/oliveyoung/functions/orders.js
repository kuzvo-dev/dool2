/**
 * 주문·배송 확인: 로그인(연결)해야 된다. 올리브영 주문/배송 조회 화면을 열어 최근 주문의 주문일·상품·결제 금액·배송 방법(오늘드림·일반 배송·매장 픽업)·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·취소/반품)를 읽어 정리한다. '주문한 거 언제 와?', '쓰던 클렌징폼 뭐였지?'에 먼저 쓴다. 다시 사려면 상품 번호로 oliveyoung_prepare_order에 넘긴다.
 * @draft converted from v1 skills/oliveyoung/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oliveyoung.co.kr/store/mypage/getOrderList.do", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "CJ ONE 통합회원 아이디|주문일자|주문/배송 조회|배송조회")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "CJ ONE 통합회원 아이디|아이디 저장")) return kit.stop("올리브영에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("올리브영 주문/배송 조회 화면이에요. 최근 주문 {{count}}건까지 주문일·상품 이름과 개수·결제 금액·배송 방법(오늘드림·일반 배송·매장 픽업)·지금 상태(결제 완료·배송 준비·배송 중·배송 완료·취소/반품)를 읽어 짧게 정리해요. 배송 중인 주문은 '배송조회'로 택배사와 마지막 단계만 읽어요. 다시 사려는 상품이면 상품 링크의 goodsNo를 함께 알려 줘요. 취소·반품·리뷰 쓰기 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
