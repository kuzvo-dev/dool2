/**
 * 상품 찾기: 오아시스마켓에서 상품을 검색어로 찾아 이름(용량 포함)·판매가·정가·할인율·쿠폰 적용가·단위 가격·보관(냉장·냉동)·배송 종류(오아시스배송 등)·별점·리뷰 수·상품 번호·링크를 돌려준다. 로그인 없이 된다. 유기농·무항생제 같은 조건은 검색어에 넣는다(예: 유기농 바나나). 주문하려면 oasis_market_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/oasis-market/tools.json "search" (v1 status: 검증됨(2026-11-17, 우유·유기농 바나나 검색)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 우유, 유기농 바나나, 두부)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oasis.co.kr/product/search?keyword={{keyword|url}}", s))
  screen = undefined
  try {
    screen = await read()
    // v1 also waited for the list "li.pListItem"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("오아시스마켓에서 '{{keyword}}'(으)로 찾은 상품이 없어요. 다른 말로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "li.pListItem" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"image","product_id":"product_id","price":"price","regular_price":"regular_price","discount":"discount","coupon_price":"coupon_price","unit_price":"unit_price","storage":"storage","delivery":"delivery","rating":"rating","reviews":"reviews","link":"https://www.oasis.co.kr/product/detail/{{product_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("2~4개를 이름·가격으로 짧게 보여 주고 고르게 해요. 쿠폰 적용가는 쿠폰을 받아야 되는 값이라고 함께 말해요. 3만 원 미만이면 배송비가 붙을 수 있어요. 주문하려면 oasis_market_prepare_order에 product_id와 개수를 넘겨요.", s), screen: s.__screen }
}
