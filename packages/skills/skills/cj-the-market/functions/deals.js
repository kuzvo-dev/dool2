/**
 * 핫딜 보기: CJ더마켓 핫딜(특가) 목록을 열어 지금 할인 중인 상품의 이름·판매가·할인 전 가격·할인율·보관·도착 예정·표시·상품 번호를 돌려준다. 로그인 없이 된다. '이번 주 핫딜에 만두 있어?'면 결과에서 그 말이 든 상품만 골라 말한다. 주문하려면 cj_the_market_prepare_order.
 * @draft converted from v1 skills/cj-the-market/tools.json "deals" (v1 status: 검증됨(2026-11-17, 핫딜 목록)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} [args.limit] 몇 개까지 (기본 20)
 * returns products: list 상품
 */
async function deals(args = {}) {
  const s = kit.scope(args, {"limit":20})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.cjthemarket.com/the/product/special-product-list", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "div.product__item[data-prdcd]"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "div.product__item[data-prdcd]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"image","product_id":"product_id","price":"price","regular_price":"regular_price","discount":"discount","storage":"storage","arrival":"arrival","flags":"flags","rating":"rating","reviews":"reviews","link":"https://www.cjthemarket.com/the/product/product-main?prdCd={{product_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("사용자가 찾는 종류(만두·햇반 등)가 있으면 그것만, 없으면 할인율이 큰 것 3~5개를 보여 줘요. 주문하려면 cj_the_market_prepare_order에 product_id를 넘겨요.", s), screen: s.__screen }
}
