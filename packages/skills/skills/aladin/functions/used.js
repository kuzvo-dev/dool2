/**
 * 중고 가격 보기: 알라딘 중고 검색으로 책마다 새 책 가격·전자책 가격·알라딘 직접 중고 최저가·광활한 우주점(매장) 중고 최저가·판매자 중고 최저가와 각각의 개수를 돌려준다. 로그인 없이 된다. '새 책보다 싼 중고 있어?'에 쓴다. 가격이 '-'면 그 종류 중고가 없다. 중고로 주문하려면 aladin_prepare_order에 item_id와 used=true를 넘긴다.
 * @draft converted from v1 skills/aladin/tools.json "used" (v1 status: 검증됨(2026-11-17, 데미안 중고 검색)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 책 제목·저자 (예: 어린 왕자, 데미안 민음사)
 * @param {number} [args.limit] 몇 권까지 (기본 5)
 * returns books: list 책과 중고 가격
 */
async function used(args = {}) {
  const s = kit.scope(args, {"limit":5})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.aladin.co.kr/search/wsearchresult.aspx?SearchTarget=Used&SearchWord={{keyword|url}}", s))
  screen = undefined
  try {
    screen = await read()
    // v1 also waited for the list "div.ss_book_box"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("알라딘에 '{{keyword}}' 중고가 없어요. 새 책은 aladin_search로 찾아볼 수 있어요.", s, {})
  screen = screen || (await read())
  // v1 extracted "div.ss_book_box:has(table.usedtable01)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["books"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","image":"image","author":"author","publisher":"publisher","new_price":"new_price","ebook_price":"ebook_price","aladin_used":"aladin_used","aladin_used_count":"aladin_used_count","store_used":"store_used","store_used_count":"store_used_count","seller_used":"seller_used","seller_used_count":"seller_used_count","item_id":"item_id","used_link":"used_link","link":"{{#item_id}}https://www.aladin.co.kr/shop/wproduct.aspx?ItemId={{item_id}}{{/item_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("찾는 책의 새 책 가격과 가장 싼 중고(알라딘 직접·매장·판매자 중)를 나란히 보여 줘요. 판매자 중고는 배송비가 따로 붙을 수 있다고 말해요. 중고로 주문하려면 aladin_prepare_order에 item_id와 used=true를 넘겨요.", s), screen: s.__screen }
}
