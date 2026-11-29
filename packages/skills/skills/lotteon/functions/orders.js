/**
 * 주문·배송 조회: 롯데ON 주문배송 내역(주문일·상품·결제 금액·주문 상태·배송 상태)을 연다. 로그인해야 한다. '니트 출발했어?' 같은 질문, 취소·반품 전 확인에 쓴다. 취소·반품은 lotteon_cancel_return.
 * @draft converted from v1 skills/lotteon/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.item] 특정 상품만 볼 때 그 이름 일부 (예: 니트). 없으면 최근 주문 전체
 */
async function orders(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lotteon.com/p/order/mylotte/orderDeliveryList", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|롯데ON 로그인")) return kit.stop("롯데ON 주문을 보려면 먼저 롯데ON을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("롯데ON 주문배송 조회 화면이에요. 최근 주문을 위에서부터 읽어 주문일·상품 이름·옵션·수량·결제 금액·주문 상태(결제완료/상품준비중/배송중/배송완료 등)·도착 예정일을 짧은 표로 정리해요. '{{item}}'이 있으면 그 상품만 골라요. 배송중이면 '배송조회'로 택배사·현재 위치를 읽어도 돼요(읽기만). 취소·반품·구매확정 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('lotteon')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
