/**
 * 레저·입장권 찾기: 로그인 없이 된다. 키워드(예: 아쿠아리움, 워터파크, 서울 스파)로 NOL(야놀자) 국내 레저·입장권 상품을 찾아 이름·상품 id·분류·지역·평점·후기 수·최저가·정가·링크를 돌려준다. 날짜별 남은 수량과 권종은 상품 화면에서 본다: 사려면 yanolja_prepare_ticket.
 * @draft converted from v1 skills/yanolja/tools.json "leisure_search" (v1 status: 초안); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 레저·입장권 (예: 아쿠아리움, 캐리비안베이, 제주 요트)
 * @param {number} [args.max_price] 최대 가격(원). 없으면 비워 둔다
 * returns items: list 레저·입장권 상품
 */
async function leisure_search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://nol.yanolja.com/discovery/list/search/PRODUCT_CATEGORY_LEISURE?q={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "개 검색결과|검색 결과가 없|검색결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개 검색결과|검색 결과가 없|검색결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없|검색결과가 없")) return kit.stop("'{{keyword}}'(으)로는 레저·입장권 상품이 안 나와요. 다른 말로 찾아볼까요?", s, {})
  screen = await read()
  // v1 also waited for the list "a[data-card-type][href*='/leisure/']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[data-card-type][href*='/leisure/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["items"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { items: kit.value("{{items}}", s), next: kit.fill("가격·평점으로 2~3개를 보여 주고 고르게 해요. 사려면 yanolja_prepare_ticket에 product_id·날짜·수량을 넘겨요.", s), screen: s.__screen }
}
