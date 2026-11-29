/**
 * 상품 찾기: 코스트코 온라인몰에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 번호·가격·단위 가격·할인 금액·평점·리뷰 수·재고·배송비 포함 여부·링크). 로그인 없이 된다. '커클랜드 올리브유 있어?'처럼 있는지 확인하거나 단위 가격을 견줄 때 쓴다. 매장 가격과 다를 수 있다. 사려면 costco_prepare_order에 product_id를 넘긴다(회원 로그인 필요).
 * @draft converted from v1 skills/costco/tools.json "search" (v1 status: 검증됨(2026-11-17, 검색·낮은 가격순)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 커클랜드 올리브유, 키친타월)
 * @param {string} [args.sort] 정렬: relevance = 관련순(기본), price-asc = 낮은 가격순, price-desc = 높은 가격순, ratings-desc = 평점순 (relevance | price-asc | price-desc | ratings-desc)
 * returns products: list 상품
 * returns total: integer 전체 검색 결과 수
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"relevance"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.costco.co.kr/search?text={{keyword|url}}&sort={{sort}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v2/sites/korea/search\?/; see data.json
  s["res"] = s["res"] || undefined
  s["products"] = kit.mapRows(kit.pick(s, "res.products"), {"name":"name","product_id":"code","price":"price.value","unit_price":"pricePerUnit.formattedValue","unit":"unitType","discount":"discountPrice.formattedValue","rating":"averageRating","reviews":"numberOfReviews","stock":"stock.stockLevelStatus","shipping_included":"shippingIncluded","link":"https://www.costco.co.kr{{url}}","image":"{{#images.0.url}}https://www.costco.co.kr{{images.0.url}}{{/images.0.url}}"}, 20)
  return { products: kit.value("{{products}}", s), total: kit.value("{{res.pagination.totalResults}}", s), next: kit.fill("있는지·가격·단위 가격·평점을 짧게 알려 줘요. 품절(outOfStock)이면 그렇다고 말해요. 주문하려면 costco_prepare_order에 product_id를 넘겨요.", s) }
}
