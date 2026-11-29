/**
 * 상품 찾기: 롯데ON에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 id·브랜드·지금 가격·정가·할인율·평점·리뷰 수·배송 표시·품절 여부·링크). 로그인 없이 된다. '15만 원 이하'처럼 가격대가 있으면 max_price를, 싼 것부터 보려면 sort를 price.asc로. 광고 상품이 앞에 섞일 수 있다. 사려면 상품 링크를 열어 브라우저 도구로, 주문 상태는 lotteon_orders. 가격 조건은 받은 결과에서 거른다(낮은 가격순이 필요하면 받은 목록을 정렬해 보여 준다).
 * @draft converted from v1 skills/lotteon/tools.json "search" (v1 status: 검증됨(2026-11-17, 검색·가격대)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 남성 겨울 코트, 니트)
 * @param {number} [args.min_price] 최소 가격(원). 없으면 비워 둔다
 * @param {number} [args.max_price] 최대 가격(원) (예: 15만 원 이하면 150000)
 * returns products: list 상품
 * returns total: integer 전체 검색 결과 수
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lotteon.com/csearch/search/search?render=search&platform=pc&mallId=1&q={{keyword|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //csearch/search/search\?.*render=qapi/; see data.json
  s["res"] = s["res"] || undefined
  s["products"] = kit.mapRows(kit.pick(s, "res.itemList"), {"name":"pdName","product_id":"pdId","brand":"brandName","price":"priceInfo.finalPrice","original":"priceInfo.original","discount":"priceInfo.discount","rating":"reviewInfo.reviewScore","reviews":"reviewInfo.reviewCount","flags":"additionalFlagList.*.name","tomorrow":"deliveryInfo.tomorrowArriveYn","sold_out":"soldOutYn","link":"https://www.lotteon.com/p/product/{{pdId}}","image":"brazeData.image"}, 20)
  s["products"] = kit.filterRows(kit.pick(s, "products"), "price", "gte", kit.fill("{{min_price}}", s))
  s["products"] = kit.filterRows(kit.pick(s, "products"), "price", "lte", kit.fill("{{max_price}}", s))
  return { products: kit.value("{{products}}", s), total: kit.value("{{res.total}}", s), next: kit.fill("가격·평점·리뷰 수·배송을 견줘 2~3개를 짧은 표로 보여 주고 고르게 해요. 결과가 0개면 더 짧은 말이나 다른 가격대로 다시 찾아봐요.", s) }
}
