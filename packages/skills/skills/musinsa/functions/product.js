/**
 * 상품 가격·정보 보기: 로그인 없이 된다. 무신사 상품 번호로 상품 화면을 열어 이름·브랜드·정가·지금 판매가·할인율·적립금·후기 수·만족도를 돌려준다. '세일하면 알려 줘'는 이 도구를 goal_create로 하루 한두 번 불러 판매가가 내려갔는지 견주면 된다. 사이즈 재고는 화면에서 사이즈 목록을 열어야 보여서 이 도구는 돌려주지 않는다(musinsa_prepare_order에서 확인).
 * @draft converted from v1 skills/musinsa/tools.json "product" (v1 status: 검증됨(2026-11-17, 상품 번호로 판매가·할인율·후기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.product_no musinsa_search가 준 상품 번호 (예: 6887569)
 * returns name: string
 * returns brand: string
 * returns price: integer 지금 판매가 (원)
 * returns normal_price: integer 정가 (원)
 * returns discount: number 할인율 (%)
 * returns on_sale: boolean 세일 중인지
 * returns points: integer 적립금 (원)
 * returns reviews: integer 후기 수
 * returns satisfaction: number 만족도 (5점 만점)
 * returns sale_status: string SALE 판매 중, SOLDOUT 품절 등
 * returns link: string
 */
async function product(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.musinsa.com/products/{{product_no|digits}}", s))
  screen = undefined
  s["p"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.meta.data"})
  return { name: kit.value("{{p.goodsNm}}", s), brand: kit.value("{{p.brandInfo.brandName}}", s), price: kit.value("{{p.goodsPrice.finalPrice}}", s), normal_price: kit.value("{{p.goodsPrice.normalPrice}}", s), discount: kit.value("{{p.goodsPrice.finalDiscount}}", s), on_sale: kit.value("{{p.goodsPrice.isSale}}", s), points: kit.value("{{p.goodsPrice.savePoint}}", s), reviews: kit.value("{{p.goodsReview.totalCount}}", s), satisfaction: kit.value("{{p.goodsReview.satisfactionScoreDecimal}}", s), sale_status: kit.value("{{p.goodsSaleType}}", s), link: kit.value("https://www.musinsa.com/products/{{product_no|digits}}", s), next: kit.fill("판매가와 할인율을 짧게 알려 줘요. 세일 알림을 부탁받았으면 지금 판매가를 기준으로 goal_create로 하루 한두 번 이 도구를 불러 더 내려가면 알려요.", s) }
}
