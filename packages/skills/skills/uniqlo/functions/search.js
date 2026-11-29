/**
 * 상품 찾기: 로그인 없이 된다. 유니클로(GU 포함)에서 검색어로 상품을 찾아 이름·성별·사이즈 범위·가격·할인 표시·별점·상품 번호·가격 그룹·보이는 색상 코드·링크·사진을 돌려준다. 검색 화면을 열어 상품 칸을 읽는다(첫 화면 24개 안팎). 재고는 uniqlo_stock(매장은 uniqlo_store_stock)에 product_no·color_code와 사이즈 코드를 넘긴다 — 사이즈 코드: XS 002·S 003·M 004·L 005·XL 006·XXL 007·3XL 008. 다른 색상은 상품 링크를 열면 보인다. 주문은 uniqlo_prepare_order. 세일 알림은 goal_create로 하루 한 번 불러 가격·할인 표시가 바뀌었는지 보면 된다.
 * @draft converted from v1 skills/uniqlo/tools.json "search" (v1 status: 검증됨(2026-11-20, 히트텍·니트 검색, 성별·가격 거르기, 화면의 상품 칸 읽기 — 검색 결과가 서버 렌더링으로 바뀜)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 히트텍 크루넥, 스웨터, 울트라라이트다운, 배럴진)
 * @param {string} [args.gender] 성별로 거르기 (비우면 모두) (WOMEN | MEN | KIDS | BABY | UNISEX)
 * @param {number} [args.max_price] 최대 가격(원). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.uniqlo.com/kr/ko/search?q={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "결과:|검색 결과가 없|일치하는 상품이 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "결과:|검색 결과가 없|일치하는 상품이 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없|일치하는 상품이 없")) return kit.stop("유니클로에서 '{{keyword}}'로 나온 상품이 없어요. 낱말을 줄여 다시 찾아요.", s, {})
  screen = screen || (await read())
  // v1 extracted "a.product-tile__link, a[href*='/products/E']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["real"] = kit.filterRows(kit.pick(s, "all"), "product_no", "has", kit.fill("", s))
  s["g"] = kit.filterRows(kit.pick(s, "real"), "gender", "eq", kit.fill("{{gender}}", s))
  s["cheap"] = kit.filterRows(kit.pick(s, "g"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","gender":"gender","sizes":"sizes","product_no":"product_no","price_group":"price_group","color_code":"color_code","price":"price","sale":"sale","rating":"rating","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 이름·가격(할인가)·별점으로 짧게 보여 줘요. 사용자가 색상·사이즈를 말했으면 그 코드로 uniqlo_stock을 불러 온라인 재고를 확인해요.", s), screen: s.__screen }
}
