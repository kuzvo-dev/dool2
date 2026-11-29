/**
 * 상품 찾기: 쿠팡에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 id·지금 가격·할인 전 가격·평점·리뷰 수·배송 배지(로켓배송 등)·도착 예정·배송비·광고 여부·링크). 로그인 없이 된다. 싼 것부터 보려면 sort를 salePriceAsc로. 가격 거르기는 없어서 '3만 원 이하'면 price로 골라 준다. 광고(ad)는 따로 알려 준다. 사려면 coupang_prepare_order에 product_id·item_id·vendor_item_id를 넘긴다.
 * @draft converted from v1 skills/coupang/tools.json "search" (v1 status: 검증됨(2026-11-18, 사용자 Chrome에서 두부·김치 검색 20개)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 무선 청소기, 물티슈 캡형)
 * @param {string} [args.sort] 정렬: scoreDesc = 쿠팡 랭킹순(기본), salePriceAsc = 낮은 가격순, salePriceDesc = 높은 가격순, saleCountDesc = 판매량순, latestAsc = 최신순 (scoreDesc | salePriceAsc | salePriceDesc | saleCountDesc | latestAsc)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"scoreDesc"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.coupang.com/", s))
  screen = undefined
  screen = await kit.waitFor(page, "로켓배송|Access Denied|사용권한이 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "로켓배송|Access Denied|사용권한이 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "Access Denied|사용권한이 없|사용권한이 제한")) return kit.stop("쿠팡이 지금 이 브라우저의 접속을 막고 있어요. 같은 상품을 다른 쇼핑몰(11번가·G마켓·네이버 쇼핑)에서 찾아 이어 갈게요.", s, { blocked: true })
  // v1 slept 1200 ms here; the sandbox has no timers, the next read polls instead
  await page.goto(kit.fill("https://www.coupang.com/np/search?q={{keyword|url}}&sorter={{sort}}&listSize=36", s))
  screen = undefined
  screen = await kit.waitFor(page, "에 대한 검색결과|검색결과가 없|Access Denied|사용권한이 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "에 대한 검색결과|검색결과가 없|Access Denied|사용권한이 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "Access Denied|사용권한이 없|사용권한이 제한")) return kit.stop("쿠팡이 지금 이 브라우저의 접속을 막고 있어요. 같은 상품을 다른 쇼핑몰(11번가·G마켓·네이버 쇼핑)에서 찾아 이어 갈게요.", s, { blocked: true })
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없")) return kit.stop("쿠팡에서 '{{keyword}}' 상품을 찾지 못했어요. 더 짧은 이름이나 다른 말로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "#product-list > li:has(a[href*='/vp/products/'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","image":"{{#img_path}}https://thumbnail.coupangcdn.com/thumbnails/remote/230x230ex{{img_path}}{{/img_path}}","product_id":"product_id","item_id":"item_id","vendor_item_id":"vendor_item_id","price":"price","original":"original","rating":"rating","reviews":"reviews","badges":"badges","arrival":"arrival","shipping":"shipping","ad":"ad","link":"https://www.coupang.com/vp/products/{{product_id}}?itemId={{item_id}}&vendorItemId={{vendor_item_id}}"}, undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("가격·평점·리뷰 수·로켓배송 여부·도착 예정을 견줘 2~4개를 골라 show_cards로 사진(image)·가격·주소(link)를 카드로 붙이고, 글로는 고른 이유·차이만 짧게 말해요(광고는 광고라고 밝혀요). 사려면 coupang_prepare_order.", s), screen: s.__screen }
}
