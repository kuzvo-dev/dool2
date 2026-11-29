/**
 * 상품 찾기: 로그인 없이 된다. 무신사에서 검색어로 상품을 찾아 브랜드·이름·정가·판매가·할인율·후기 수·후기 점수·품절 여부·빠른 배송 안내·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면에 함께 담겨 온 결과를 읽는다. 가격대는 min_price·max_price, 정렬은 sort(인기·신상품·낮은 가격·높은 가격·할인율·후기 많은 순), 성별은 gender. 사이즈·가격을 더 보려면 musinsa_product, 주문하려면 musinsa_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/musinsa/tools.json "search" (v1 status: 검증됨(2026-11-17, 패딩·후드티 검색, 정렬·가격대, 화면에 담긴 데이터 읽기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드 (예: 패딩, 나이키 운동화, 무신사 스탠다드 슬랙스)
 * @param {string} [args.sort] 정렬: POPULAR 추천순, NEW 신상품, LOW_PRICE 낮은 가격, HIGH_PRICE 높은 가격, DISCOUNT_RATE 할인율, REVIEW 후기 많은 순 (POPULAR | NEW | LOW_PRICE | HIGH_PRICE | DISCOUNT_RATE | REVIEW)
 * @param {string} [args.gender] A 전체, M 남성, F 여성 (기본 전체) (A | M | F)
 * @param {number} [args.min_price] 최소 판매가(원). 없으면 비워 둔다
 * @param {number} [args.max_price] 최대 판매가(원) (예: 10만 원 이하면 100000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"POPULAR","gender":"A","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.musinsa.com/search/goods?keyword={{keyword|url}}&gf={{gender}}&sortCode={{sort}}{{#min_price}}&minPrice={{min_price}}{{/min_price}}{{#max_price}}&maxPrice={{max_price}}{{/max_price}}", s))
  screen = undefined
  s["found"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.dehydratedState.queries.0.state.data.pages.0.items"})
  s["products"] = kit.mapRows(kit.pick(s, "found"), {"name":"goodsName","brand":"brandName","product_no":"goodsNo","price":"finalPrice","normal_price":"normalPrice","discount":"finalDiscount","rating":"reviewScore","reviews":"reviewCount","sold_out":"isSoldOut","gender":"displayGenderText","delivery":"plusDeliveryGuideText","link":"https://www.musinsa.com/products/{{goodsNo}}","image":"thumbnail"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 브랜드·이름·판매가(할인율)·후기로 짧게 보여 주고 고르게 해요. 품절은 빼요. 사이즈·지금 가격을 보려면 musinsa_product, 주문하려면 musinsa_prepare_order에 product_no를 넘겨요.", s) }
}
