/**
 * 상품 찾기: KREAM에서 신발·옷·가방 등 리셀 상품을 찾아 지금 바로 살 수 있는 가격(즉시 구매가)과 인기 지표를 돌려준다(브랜드·이름·상품 id·즉시 구매가·발매가 대비 할인율·관심 수·리뷰 수·거래 수·빠른배송·링크). 로그인 없이 된다. 사이즈별 시세와 최근 체결가는 kream_price에 product_id를 넘긴다.
 * @draft converted from v1 skills/kream/tools.json "search" (v1 status: 검증됨(2026-11-17, 검색)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 뉴발란스 530, 나이키 덩크 로우 판다, 모델번호 U530JPB)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://kream.co.kr/search?keyword={{keyword|url}}&tab=products", s))
  screen = undefined
  screen = await kit.waitFor(page, "관심 \\d|검색 결과가 없|검색결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "관심 \\d|검색 결과가 없|검색결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없|검색결과가 없")) return kit.stop("KREAM에서 '{{keyword}}' 상품을 찾지 못했어요. 영어 이름이나 모델번호로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "a.product_card[href^='/products/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["products"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { products: kit.value("{{products}}", s), next: kit.fill("이름·즉시 구매가·거래 수로 2~3개를 보여 주고 고르게 해요. 사이즈별 최근 거래가를 보려면 kream_price에 product_id를 넘겨요.", s), screen: s.__screen }
}
