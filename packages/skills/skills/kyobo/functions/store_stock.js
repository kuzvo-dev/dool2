/**
 * 매장 재고 보기: 고른 책의 상품 화면을 열어 교보문고 매장(광화문점·강남점 등)별 재고와 책 위치를 확인한다. 로그인 없이 된다. '오늘 광화문점에서 찾아갈 수 있어?'에 쓴다. 바로드림(매장에서 받기)으로 주문하려면 kyobo_prepare_order에 store를 함께 넘긴다.
 * @draft converted from v1 skills/kyobo/tools.json "store_stock" (v1 status: 검증됨(2026-11-17, 상품 화면 → 매장별 재고 창 열기까지)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.product_id kyobo_search가 준 상품 번호 (예: S000000620181)
 * @param {string} [args.title] 책 제목 (사용자에게 보일 말)
 * @param {string} [args.store] 매장 이름 (예: 광화문점, 강남점). 모르면 비워 둔다
 */
async function store_stock(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://product.kyobobook.co.kr/detail/{{product_id}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "장바구니|바로드림|품절|절판")
  if (!screen.found) return kit.stop("이 책 화면이 열리지 않았어요. 번호가 바뀌었을 수 있어요. kyobo_search로 다시 찾아볼게요.", s)
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("매장 재고 · 위치", s)))) return kit.stop("Could not find 매장 재고 · 위치 on the page", s)
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  return { handoff: kit.fill("{{title}}의 '매장별 재고 및 도서위치' 창을 연 화면이에요. 표는 매장 이름 줄(광화문·강남처럼 '점'을 뺀 이름)과 그 아래 재고 수 줄이 번갈아 있어요. 매장 '{{store}}'가 있으면 그 매장 재고 수를, 비어 있으면 재고가 있는 매장 3~5곳을 정리해요. 책 위치가 필요하면 그 매장의 재고 수 링크를 눌러 서가 위치만 읽어요. 다른 버튼은 누르지 않아요. 재고는 실시간으로 바뀐다고 함께 말해요. 바로드림 주문은 kyobo_prepare_order에 store를 넘겨요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
