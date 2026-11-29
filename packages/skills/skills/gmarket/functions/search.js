/**
 * 상품 찾기: G마켓에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 번호·가격·정가·배송(오늘출발·배송비)·만족도·상품평 수·구매 수·브랜드·판매자·링크). 로그인 없이 된다. 싼 것부터 보려면 sort 1, 많이 팔린 순은 8. 가격 거르기는 없어서 '5만 원 이하'면 sort 1로 찾고 price로 고른다. 사이즈 같은 조건은 keyword에 넣는다(예: 운동화 260). 사려면 gmarket_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/gmarket/tools.json "search" (v1 status: 검증됨(2026-11-18, 사용자 Chrome에서 운동화·섬유유연제 검색 20개, 사진·링크)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 운동화 260, 캠핑 의자)
 * @param {string} [args.sort] 정렬: 7 = 추천순(기본), 8 = 판매 인기순, 1 = 낮은 가격순, 2 = 높은 가격순, 13 = 상품평 많은 순, 3 = 신규 상품순 (7 | 8 | 1 | 2 | 13 | 3)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"7"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.gmarket.co.kr/n/search?keyword={{keyword|url}}&s={{sort}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "판매가|검색결과가 없|검색 결과가 없|봇 확인")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "판매가|검색결과가 없|검색 결과가 없|봇 확인", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "봇 확인 절차|봇\\(Bot\\)이란")) return kit.stop("G마켓이 지금 로봇 확인을 요청하고 있어요. 열어 둔 탭의 로봇 확인을 browser_request_tap(그림)이나 browser_request_code(kind: \"captcha\", 글자)로 폰에서 풀고 다시 찾아요.", s, {})
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없|검색 결과가 없")) return kit.stop("G마켓에서 '{{keyword}}' 상품을 찾지 못했어요. 더 짧은 이름이나 다른 말로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "div.box__component-itemcard:has(a.link__item[href*='goodscode='])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["products"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { products: kit.value("{{products}}", s), next: kit.fill("가격·배송비·만족도·상품평 수를 견줘 2~3개를 짧은 표로 보여 주고 고르게 해요. 사려면 gmarket_prepare_order에 product_id를 넘겨요.", s), screen: s.__screen }
}
