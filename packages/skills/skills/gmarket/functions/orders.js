/**
 * 주문·배송 조회: G마켓 주문 내역(주문일·상품·옵션·결제 금액·주문 상태·배송 상태)을 연다. 로그인해야 한다. '캠핑 의자 출발했어?' 같은 질문, 다시 주문할 상품 찾기, 취소·반품 전 확인에 쓴다. 다시 주문은 gmarket_prepare_order, 취소·반품은 gmarket_cancel_return.
 * @draft converted from v1 skills/gmarket/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.item] 특정 상품만 볼 때 그 이름 일부 (예: 캠핑 의자). 없으면 최근 주문 전체
 */
async function orders(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://myg.gmarket.co.kr/ContractList/ContractList", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|로그인 상태 유지")) return kit.stop("G마켓 주문을 보려면 먼저 G마켓을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("G마켓 나의 쇼핑(주문 내역) 화면이에요. 최근 주문을 위에서부터 읽어 주문일·상품 이름·옵션·수량·결제 금액·주문 상태(입금확인/배송준비중/배송중/배송완료 등)·발송 예정일을 짧은 표로 정리해요. '{{item}}'이 있으면 그 상품만 골라요. 배송중이면 '배송조회'로 택배사·현재 위치를 읽어도 돼요(읽기만). 다시 주문할 거면 상품 번호(goodscode)도 적어 둬요. 취소·반품·구매결정 버튼은 누르지 않아요. 로봇 확인 화면이 나오면 그림 고르기는 browser_request_tap, 글자 입력은 browser_request_code(kind: \"captcha\")로 폰에서 풀어 이어 가요. 로그인 화면이 나오면 connect_ask('gmarket')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
