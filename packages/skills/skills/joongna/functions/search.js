/**
 * 매물·시세 찾기: 중고나라에서 중고 매물을 찾고 시세를 함께 돌려준다: 검색된 매물의 평균·최고·최저 가격, 전체 매물 수, 매물 목록(제목·상품 id·가격·찜·채팅 수·올린 때·무료배송·링크). 로그인 없이 된다. 판매완료 매물은 빠진다. '20만 원 안쪽'이면 max_price, 싼 것부터면 sort PRICE_ASC_SORT. 제목에 '삽니다·구합니다'(사는 글)나 게임 칩·부품만 파는 글이 섞이니 제목을 보고 거른다. 번개장터(bunjang_search)·당근(daangn_search)도 함께 보면 매물과 시세를 더 넓게 본다. 판매자에게 물어보려면 joongna_send_chat.
 * @draft converted from v1 skills/joongna/tools.json "search" (v1 status: 검증됨(2026-11-17, 시세 요약·가격대·정렬)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 물건 (예: 닌텐도 스위치 OLED, 아이폰 15 128GB)
 * @param {string} [args.sort] 정렬: RECOMMEND_SORT = 추천순(기본), RECENT_SORT = 최신순, PRICE_ASC_SORT = 낮은 가격순, PRICE_DESC_SORT = 높은 가격순 (RECOMMEND_SORT | RECENT_SORT | PRICE_ASC_SORT | PRICE_DESC_SORT)
 * @param {number} [args.min_price] 최소 가격(원) (기본 0). 부품·사는 글을 거르려면 시세의 절반쯤으로
 * @param {number} [args.max_price] 최대 가격(원) (예: 20만 원 안쪽이면 200000)
 * returns avg_price: integer 검색된 매물 평균 가격(원)
 * returns max_price: integer 가장 높은 가격(원)
 * returns min_price: integer 가장 낮은 가격(원)
 * returns total: integer 검색된 매물 수
 * returns items: list 매물
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"RECOMMEND_SORT","min_price":0,"max_price":100000000})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://web.joongna.com/search/{{keyword|url}}?sort={{sort}}&minPrice={{min_price}}&maxPrice={{max_price}}&page=1", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색결과|검색 결과")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색결과|검색 결과", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없|검색 결과가 없|총 0개")) return kit.stop("중고나라에 '{{keyword}}' 매물이 지금 없어요(그 가격대에는 없을 수도 있어요). 다른 이름이나 가격대로 찾아볼까요?", s, {})
  screen = screen || (await read())
  s["summary"] = kit.find(screen, {"avg":"평균 가격\\s+([\\d,]+)원","max":"가장 높은 가격\\s+([\\d,]+)원","min":"가장 낮은 가격\\s+([\\d,]+)원","total":"총 ([\\d,]+)개"})
  screen = screen || (await read())
  // v1 extracted "a[href^='/product/']:has(p)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["items"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { avg_price: kit.value("{{summary.avg}}", s), max_price: kit.value("{{summary.max}}", s), min_price: kit.value("{{summary.min}}", s), total: kit.value("{{summary.total}}", s), items: kit.value("{{items}}", s), next: kit.fill("시세(평균·최저·최고, 사는 글·부품은 빼고 본 대략의 가격대)를 먼저 말하고, 조건에 맞는 매물 3~5개를 가격·올린 때와 함께 보여 줘요. 판매자에게 물어보려면 joongna_send_chat(로그인 필요).", s), screen: s.__screen }
}
