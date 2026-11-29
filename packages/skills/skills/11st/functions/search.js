/**
 * 상품 찾기: 11번가에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 id·가격·배송비·판매자 평점·리뷰 수·구매 수·판매자·배송 안내·링크). 로그인 없이 된다. 최저가를 찾으면 sort를 L(낮은 가격순)로, 가격대가 있으면 min_price·max_price를 넣는다. 광고·묶음 상품이 섞여 있으니 이름을 보고 고른다. 사려면 11st_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/11st/tools.json "search" (v1 status: 검증됨(2026-11-17, 검색·낮은 가격순·가격대)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 무선 이어폰, 섬유유연제 3L)
 * @param {string} [args.sort] 정렬: NP = 11번가 랭킹순(기본), SPS = 인기순, L = 낮은 가격순(최저가 찾기) (NP | SPS | L)
 * @param {number} [args.min_price] 최소 가격(원). 없으면 비워 둔다
 * @param {number} [args.max_price] 최대 가격(원) (예: 3만 원 이하면 30000)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"NP"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://search.11st.co.kr/pc/total-search?kwd={{keyword|url}}&tabId=TOTAL_SEARCH&sortCd={{sort}}&fromPrice={{min_price}}&toPrice={{max_price}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "배송비|검색 결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "배송비|검색 결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없습니다")) return kit.stop("11번가에서 '{{keyword}}' 상품을 찾지 못했어요. 더 짧은 이름이나 다른 말로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "li.c-search-list__item:has(a.c-card-item__anchor[href*='/products/'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["products"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { products: kit.value("{{products}}", s), next: kit.fill("가격·평점·리뷰 수·배송을 견줘 2~3개를 짧은 표로 보여 주고 고르게 해요. 사려면 11st_prepare_order에 product_id를 넘겨요.", s), screen: s.__screen }
}
