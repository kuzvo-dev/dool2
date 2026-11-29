/**
 * 주문·배송 조회: 다이소몰 주문 내역(주문일·상품·결제 금액·주문 상태·배송 상태, 매장 픽업이면 픽업 상태)을 연다. 로그인해야 한다. '다이소 주문 언제 와?', 다시 주문할 상품 찾기, 반품 전 확인에 쓴다. 다시 주문은 daiso_mall_prepare_order, 반품은 daiso_mall_return.
 * @draft converted from v1 skills/daiso-mall/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.item] 특정 상품만 볼 때 그 이름 일부 (예: 건전지). 없으면 최근 주문 전체
 */
async function orders(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.daisomall.co.kr/or/orb/SCR_ORB_0001?tab=tab1", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|간편 로그인")) return kit.stop("다이소몰 주문을 보려면 먼저 다이소몰을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("다이소몰 주문내역 화면이에요. 최근 주문을 위에서부터 읽어 주문일·상품 이름·수량·결제 금액·받는 방법(택배/매장 픽업/오늘배송)·주문 상태(결제완료/상품준비중/배송중/배송완료/픽업대기 등)를 짧은 표로 정리해요. '{{item}}'이 있으면 그 상품만 골라요. 배송중이면 배송조회로 택배사·현재 위치를 읽어도 돼요(읽기만). 다시 주문할 거면 상품 번호(링크의 pdNo)도 적어 둬요. 취소·반품 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('daiso-mall')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
