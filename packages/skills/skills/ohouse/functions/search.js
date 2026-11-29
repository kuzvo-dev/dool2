/**
 * 가구·소품 찾기: 로그인 없이 된다. 오늘의집 쇼핑에서 가구·소품을 검색어로 찾아 이름·브랜드·판매가·할인율·평점·리뷰 수·배송비(무료배송/배송비 별도)·상품 id·링크를 돌려준다. '2인용 소파 50만 원 이하'처럼 가격대가 있으면 max_price(와 min_price)를 넣는다. 광고(AD) 상품도 섞여 있다. 사려면 ohouse_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/ohouse/tools.json "search" (v1 status: 검증됨(2026-11-17, 2인용 소파·러그 검색, 가격 거르기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 가구·소품 (예: 2인용 소파, 퀸 침대 프레임, 러그)
 * @param {number} [args.min_price] 최소 가격(원). 없으면 비워 둔다
 * @param {number} [args.max_price] 최대 가격(원) (예: 50만 원 이하면 500000)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://ohou.se/productions/feed?query={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[href*='/goods/']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[href*='/goods/']:has(> div > div:nth-child(2))" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["all"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"image","brand":"brand","price":"price","discount":"discount","rating":"rating","reviews":"reviews","shipping":"shipping","ad":"ad","product_id":"product_id","link":"https://store.ohou.se/goods/{{product_id}}"}, 60)
  s["all"] = kit.filterRows(kit.pick(s, "all"), "price", "gte", kit.fill("{{min_price}}", s))
  s["all"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "all"), {"name":"name","image":"image","brand":"brand","price":"price","discount":"discount","rating":"rating","reviews":"reviews","shipping":"shipping","ad":"ad","product_id":"product_id","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("광고가 아닌 것 위주로 2~4개를 이름·브랜드·가격·평점·리뷰 수로 보여 주고 고르게 해요. 같은 상품이 여러 번 나오면 한 번만 말해요. 배송비 별도면 그렇다고 알려 줘요. 사려면 ohouse_prepare_order에 product_id를 넘겨요.", s), screen: s.__screen }
}
