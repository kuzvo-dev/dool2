/**
 * 상품 찾기: SSG닷컴(이마트몰·트레이더스·백화점 상품 포함)에서 상품을 검색어로 찾아 브랜드·이름(용량 포함)·판매가·정상가·할인율·단위 가격(100ml당 등)·배송 종류(주간배송·새벽배송·트레이더스 배송 등)·도착 예정·별점·상품 번호·링크를 돌려준다. 로그인 없이 된다. 할인하는 것만 보려면 sale=true. 주문하려면 ssg_prepare_order에 item_id를 넘긴다.
 * @draft converted from v1 skills/ssg/tools.json "search" (v1 status: 초안); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 우유, 두부, 딸기)
 * @param {string} [args.sort] 정렬 (기본 추천순, 할인 찾기는 할인율순) (추천순 | 판매량순 | 낮은가격순 | 할인율순)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"추천순","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ssg.com/search.ssg?target=all&query={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "판매가격|검색결과가 없습니다|검색 결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "판매가격|검색결과가 없습니다|검색 결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없")) return kit.stop("SSG닷컴에서 '{{keyword}}'(으)로 찾은 상품이 없어요. 다른 말로 찾아볼까요?", s, {})
  try {
    await kit.clickText(page, kit.fill("{{sort}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "div:has(> a[href*='itemView.ssg']):has(> div > a[href*='itemView.ssg'] img)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"image","item_id":"item_id","price":"price","regular_price":"regular_price","discount":"discount","unit_price":"unit_price","delivery":"delivery","arrival":"arrival","rating":"rating","link":"https://www.ssg.com/item/itemView.ssg?itemId={{item_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("2~4개를 이름·가격·배송 종류로 짧게 보여 주고 고르게 해요. 할인 중인 것은 정상가와 함께 알려 줘요. 주문하려면 ssg_prepare_order에 item_id와 개수를 넘겨요.", s), screen: s.__screen }
}
