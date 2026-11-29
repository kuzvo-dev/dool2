/**
 * 주문·배송 조회: 코스트코 온라인 주문 내역(주문일·상품·금액·주문 상태·출고·배송 상태)을 연다. 로그인해야 한다. '전기포트 출고됐어?' 같은 질문, 다시 주문할 상품 찾기, 취소·반품 전 확인에 쓴다. 다시 주문은 costco_prepare_order, 취소·반품은 costco_cancel_return.
 * @draft converted from v1 skills/costco/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.item] 특정 상품만 볼 때 그 이름 일부 (예: 전기포트). 없으면 최근 주문 전체
 */
async function orders(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.costco.co.kr/my-account/orders", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "비밀번호 찾기|비밀번호를 잊으셨|로그인 상태 유지")) return kit.stop("코스트코 주문을 보려면 먼저 코스트코를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("코스트코 주문 내역 화면이에요. 최근 주문을 위에서부터 읽어 주문일·주문 번호 끝 4자리·상품 이름·수량·금액·주문 상태(주문접수/출고/배송중/배송완료 등)를 짧은 표로 정리해요. '{{item}}'이 있으면 그 상품만 골라요. 주문 상세를 열어 택배사·배송 상태를 읽어도 돼요(읽기만). 다시 주문할 거면 상품 번호(링크의 /p/숫자)도 적어 둬요. 취소·반품 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('costco')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
