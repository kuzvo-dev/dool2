/**
 * 상품 찾기: 로그인 없이 된다. 29CM에서 검색어로 상품(옷·가구·조명·주방·뷰티 등)을 찾아 브랜드·이름·정가·판매가·할인율·리뷰 점수·리뷰 수·좋아요 수·품절 여부·배송 안내·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면이 받은 결과(첫 50개)를 읽는다. '10만 원 안쪽'처럼 가격 조건은 max_price로 그 50개 안에서 거른다(낮은 가격순이 필요하면 sort=LOWEST_PRICE). 주문하려면 29cm_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/29cm/tools.json "search" (v1 status: 검증됨(2026-11-17, 니트·원목 조명 검색, 정렬·가격 거르기, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드 (예: 원목 조명, 캐시미어 니트, 머그컵)
 * @param {string} [args.sort] 정렬: RECOMMENDED 추천순, NEWEST 신상품, MOST_REVIEWED 리뷰 많은 순, LOWEST_PRICE 낮은 가격, HIGHEST_PRICE 높은 가격, HIGHEST_DISCOUNT 할인율, MOST_LIKED 좋아요, MOST_SOLD 판매순 (RECOMMENDED | NEWEST | MOST_REVIEWED | LOWEST_PRICE | HIGHEST_PRICE | HIGHEST_DISCOUNT | MOST_LIKED | MOST_SOLD)
 * @param {number} [args.max_price] 최대 판매가(원) (예: 10만 원 안쪽이면 100000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"RECOMMENDED","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.29cm.co.kr/store/search?keyword={{keyword|url}}&sort={{sort}}&page=1", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v\d+/listing/items/ (pick data.list); see data.json
  s["found"] = s["found"] || undefined
  s["all"] = kit.mapRows(kit.pick(s, "found"), {"name":"itemInfo.productName","brand":"itemInfo.brandName","product_no":"itemId","price":"itemInfo.displayPrice","normal_price":"itemInfo.originalPrice","discount":"itemInfo.saleRate","rating":"itemInfo.reviewScore","reviews":"itemInfo.reviewCount","likes":"itemInfo.likeCount","sold_out":"itemInfo.isSoldOut","badges":"itemInfo.textBadges.*.text","link":"https://www.29cm.co.kr/products/{{itemId}}","image":"itemInfo.thumbnailUrl"}, 50)
  s["cheap"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","brand":"brand","product_no":"product_no","price":"price","normal_price":"normal_price","discount":"discount","rating":"rating","reviews":"reviews","likes":"likes","sold_out":"sold_out","badges":"badges","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("취향에 맞을 만한 것 3~5개를 브랜드·이름·판매가(할인율)·리뷰로 짧게 보여 주고 고르게 해요. 품절은 빼요. 주문하려면 29cm_prepare_order에 product_no를 넘겨요.", s) }
}
