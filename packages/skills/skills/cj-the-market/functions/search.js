/**
 * 상품 찾기: CJ더마켓에서 상품(햇반·만두·스팸 같은 CJ제일제당 제품)을 검색어로 찾아 이름(용량·개수 포함)·판매가·할인 전 가격·할인율·보관(냉동·냉장·상온)·도착 예정·표시(무료배송·1+1 등)·별점·상품 번호·링크를 돌려준다. 로그인 없이 된다. 담거나 주문하려면 cj_the_market_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/cj-the-market/tools.json "search" (v1 status: 검증됨(2026-11-17, 만두·햇반 검색)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 왕교자, 햇반, 스팸)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.cjthemarket.com/the/search/result?query={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "개의 상품이 있어요|검색 결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개의 상품이 있어요|검색 결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없")) return kit.stop("CJ더마켓에서 '{{keyword}}'(으)로 찾은 상품이 없어요. 다른 말로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "section.search-result div.product__item[data-prdcd]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"image","product_id":"product_id","price":"price","regular_price":"regular_price","discount":"discount","storage":"storage","arrival":"arrival","flags":"flags","rating":"rating","reviews":"reviews","link":"https://www.cjthemarket.com/the/product/product-main?prdCd={{product_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("2~4개를 이름·가격·보관·도착 예정으로 짧게 보여 주고 고르게 해요. 냉동·냉장·상온을 섞으면 배송비가 따로 붙을 수 있어요(상품 화면 기준). 담거나 주문하려면 cj_the_market_prepare_order에 product_id와 개수를 넘겨요.", s), screen: s.__screen }
}
