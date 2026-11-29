/**
 * 상품 찾기: 로그인 없이 된다. W컨셉에서 검색어로 상품을 찾아 브랜드·이름·정가·판매가·쿠폰 적용가·할인율·리뷰 점수·리뷰 수·하트 수·카테고리·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면이 받은 첫 결과(60개)를 읽는다. '20만 원 이하'처럼 가격 조건은 max_price로 그 안에서 거른다. 세일 알림은 같은 검색어를 goal_create로 하루 한두 번 불러 그 상품 번호의 값이 내려갔는지 견주면 된다. 주문하려면 wconcept_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/wconcept/tools.json "search" (v1 status: 검증됨(2026-11-17, 코트·앵클 부츠 검색, 가격 거르기, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드 (예: 코트, 울 니트, 앵클 부츠)
 * @param {number} [args.max_price] 최대 가격(원, 쿠폰 적용가 기준) (예: 20만 원 이하면 200000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://display.wconcept.co.kr/search?keyword={{keyword|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //display/api/v\d+/search/result/product$/ (pick data.productList.content); see data.json
  s["found"] = s["found"] || undefined
  s["all"] = kit.mapRows(kit.pick(s, "found"), {"name":"itemName","brand":"brandNameKr","product_no":"itemCd","price":"finalPrice","sale_price":"salePrice","normal_price":"customerPrice","discount":"finalDiscountRate","rating":"reviewScore","reviews":"reviewCnt","likes":"heartCnt","category":"categoryDepthName3","tags":"infoTags","link":"https://www.wconcept.co.kr/Product/{{itemCd}}","image":"imageUrlMobile"}, 60)
  s["cheap"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","brand":"brand","product_no":"product_no","price":"price","sale_price":"sale_price","normal_price":"normal_price","discount":"discount","rating":"rating","reviews":"reviews","likes":"likes","category":"category","tags":"tags","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 브랜드·이름·최종가(할인율)·리뷰로 짧게 보여 주고 고르게 해요. 주문하려면 wconcept_prepare_order에 product_no와 원하는 색상·사이즈를 넘겨요.", s) }
}
