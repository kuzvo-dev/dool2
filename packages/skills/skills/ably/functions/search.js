/**
 * 상품 찾기: 로그인 없이 된다. 에이블리에서 검색어로 상품을 찾아 쇼핑몰(마켓)·이름·정가·판매가·할인율·구매 수·카테고리·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면이 받은 첫 결과(30~40개)를 읽는다. 검색 결과에는 리뷰 수·별점이 없다. '3만 원 이하'처럼 가격 조건은 max_price로 그 안에서 거른다. 주문하려면 ably_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/ably/tools.json "search" (v1 status: 검증됨(2026-11-17, 니트·롱패딩 검색, 가격 거르기, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 니트, 롱패딩, 부츠컷 데님)
 * @param {number} [args.max_price] 최대 판매가(원) (예: 3만 원 이하면 30000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://mobile.a-bly.com/search/search-result?query={{keyword|url}}&search_type=DIRECT", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v2/screens/SEARCH_RESULT/\?query=/ (pick components); see data.json
  s["components"] = s["components"] || undefined
  s["lists"] = kit.filterRows(kit.pick(s, "components"), "type.item_list", "eq", kit.fill("THREE_COL_GOODS_LIST", s))
  s["all"] = kit.mapRows(kit.pick(s, "lists.*.entity.item_list"), {"name":"item.name","shop":"item.market_name","product_no":"item.sno","price":"item.price","normal_price":"item.first_page_rendering.original_price","discount":"item.discount_rate","sold":"item.sell_count","category":"item.category_name","link":"https://m.a-bly.com/goods/{{item.sno}}","image":"item.image"}, 200)
  s["cheap"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","shop":"shop","product_no":"product_no","price":"price","normal_price":"normal_price","discount":"discount","sold":"sold","category":"category","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 쇼핑몰·이름·판매가(할인율)·구매 수로 짧게 보여 주고 고르게 해요. 주문하려면 ably_prepare_order에 product_no와 원하는 색상·사이즈를 넘겨요.", s) }
}
