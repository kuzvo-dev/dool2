/**
 * 상품 찾기: 로그인 없이 된다. 지그재그에서 검색어로 상품을 찾아 쇼핑몰·이름·판매가·할인율·리뷰 점수·리뷰 수·무료배송·판매 상태·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면이 받은 첫 결과(40개 남짓)를 읽는다. 정렬은 sort(인기·리뷰 많은 순·신상품·저가·고가), '3만 원 이하'처럼 가격 조건은 max_price로 그 안에서 거른다. 판매가 뒤 '~'가 붙던 상품은 옵션마다 값이 달라 가장 싼 값이다. 주문하려면 zigzag_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/zigzag/tools.json "search" (v1 status: 검증됨(2026-11-17, 니트·패딩 검색, 정렬·가격 거르기, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 니트, 패딩, 미니 스커트)
 * @param {string} [args.sort] 정렬 (비우면 추천순): SCORE_DESC 인기순, REVIEW_COUNT_DESC 리뷰 많은 순, CREATED_AT_DESC 신상품, PRICE_ASC 낮은 가격, PRICE_DESC 높은 가격 (SCORE_DESC | REVIEW_COUNT_DESC | CREATED_AT_DESC | PRICE_ASC | PRICE_DESC)
 * @param {number} [args.max_price] 최대 판매가(원) (예: 3만 원 이하면 30000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://zigzag.kr/search?keyword={{keyword|url}}{{#sort}}&order={{sort}}{{/sort}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //graphql/GetSearchResult/ (pick data.search_result.ui_item_list); see data.json
  s["items"] = s["items"] || undefined
  s["goods"] = kit.filterRows(kit.pick(s, "items"), "type", "eq", kit.fill("UX_GOODS_CARD_ITEM", s))
  s["all"] = kit.mapRows(kit.pick(s, "goods"), {"name":"title","shop":"shop_name","product_no":"catalog_product_id","price":"final_price","discount":"discount_rate","rating":"review_score","reviews":"display_review_count","free_shipping":"free_shipping","status":"sellable_status","link":"https://zigzag.kr/catalog/products/{{catalog_product_id}}","image":"image_url"}, 100)
  s["cheap"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","shop":"shop","product_no":"product_no","price":"price","discount":"discount","rating":"rating","reviews":"reviews","free_shipping":"free_shipping","status":"status","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 쇼핑몰·이름·판매가(할인율)·리뷰로 짧게 보여 주고 고르게 해요. 판매 중(ON_SALE)이 아닌 것은 빼요. 주문하려면 zigzag_prepare_order에 product_no와 원하는 색상·사이즈를 넘겨요.", s) }
}
