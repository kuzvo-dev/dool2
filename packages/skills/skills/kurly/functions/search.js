/**
 * 상품 찾기: 로그인 없이 된다. 컬리에서 상품을 검색어로 찾아 이름(용량 포함)·판매가·할인가·할인율·배송 종류(샛별배송·택배)·품절 여부·리뷰 수·한 줄 소개·상품 번호·링크를 돌려준다. 할인가가 비어 있으면 판매가가 실제 가격이다. '만 원 이하'처럼 가격 조건이 있으면 max_price를 넣는다. 주문하려면 kurly_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/kurly/tools.json "search" (v1 status: 검증됨(2026-11-17, 우유·냉동 만두 검색, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 우유, 냉동 만두, 그릭 요거트)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * @param {number} [args.max_price] 최대 판매가(원) (예: 만 원 이하면 10000). 없으면 비워 둔다
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kurly.com/search?sword={{keyword|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //search/v\d+/sites/market/normal-search\?/ (pick data.listSections.0.data.items); see data.json
  s["found"] = s["found"] || undefined
  s["all"] = kit.mapRows(kit.pick(s, "found"), {"name":"name","product_no":"no","price":"salesPrice","sale_price":"discountedPrice","discount":"discountRate","delivery":"deliveryTypeNames","sold_out":"isSoldOut","reviews":"reviewCount","about":"shortDescription","link":"https://www.kurly.com/goods/{{no}}","image":"listImageUrl"}, 50)
  s["products"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "products"), {"name":"name","product_no":"product_no","price":"price","sale_price":"sale_price","discount":"discount","delivery":"delivery","sold_out":"sold_out","reviews":"reviews","about":"about","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 2~4개를 이름·가격·배송 종류로 짧게 보여 주고 고르게 해요. 품절은 빼요. 주문하려면 kurly_prepare_order에 product_no와 개수를 넘겨요.", s) }
}
