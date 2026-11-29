/**
 * 투어·티켓 찾기: 로그인 없이 된다. 도시·명소·키워드(예: 다낭 바나힐, 오사카 나라 반나절, 파리 루브르)로 투어·입장권·액티비티 상품을 찾아 상품마다 분류·이름·상품 id·가격·평점(5점 만점)·후기 수·즉시 확정·광고 표시·링크를 돌려준다. 첫 화면 20개 안팎이다. max_price를 주면 그 값 이하만 남긴다. 날짜·옵션·무료 취소 기한은 myrealtrip_prepare_booking이 연 상품 화면에서 본다.
 * @draft converted from v1 skills/myrealtrip/tools.json "search" (v1 status: 검증됨(2026-11-17, 다낭 바나힐·오사카 나라 검색 상품·가격·평점, 가격 거르기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 도시·명소·키워드 (예: 다낭 바나힐, 오사카 근교 투어, 방콕 마사지)
 * @param {number} [args.max_price] 1인 최대 가격(원). 없으면 비워 둔다
 * returns items: list 투어·티켓 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.myrealtrip.com/search?tab=tour&q={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[href*='experiences.myrealtrip.com/products/']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[href*='experiences.myrealtrip.com/products/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["items"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { items: kit.value("{{items}}", s), next: kit.fill("평점·후기 수·가격·즉시 확정을 견줘 2~3개를 짧게 보여 주고 고르게 해요(광고 상품은 광고라고). 날짜·옵션을 고르거나 예약하려면 myrealtrip_prepare_booking에 product_id·날짜·인원을 넘겨요.", s), screen: s.__screen }
}
