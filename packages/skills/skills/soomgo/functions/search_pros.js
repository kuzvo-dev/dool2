/**
 * 고수 찾기: 로그인 없이 된다. 서비스 이름(에어컨 청소·입주청소·이사·피아노 레슨 등)으로 숨고 고수를 검색 결과 순으로 찾아 고수 이름·평점·리뷰 수·고용 횟수·경력·한 줄 소개·프로필 주소를 돌려준다. 지역은 검색어에 붙여 본다(예: 성동구 에어컨 청소). 견적을 받으려면 soomgo_prepare_request.
 * @draft converted from v1 skills/soomgo/tools.json "search_pros" (v1 status: 검증됨(2026-11-17, 에어컨 청소·이사 고수 목록)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.service 필요한 서비스 (예: 에어컨 청소, 입주청소, 원룸 이사)
 * @param {number} [args.limit] 몇 명까지 (기본 10)
 * returns pros: list 고수 (검색 결과 순)
 */
async function search_pros(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://soomgo.com/search/pro?sort=review_count&q={{service|url}}&search_type=%EC%A7%81%EC%A0%91%EC%9E%85%EB%A0%A5", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[href*='/profile/users/']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[href*='/profile/users/']:is([href*='from=search_result'],[href*='from=pro_list'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["pros"] = kit.mapRows(kit.pick(s, "found"), {"name":"name","image":"image","rating":"rating","reviews":"reviews","hires":"hires","career":"career","intro":"intro","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { pros: kit.value("{{pros}}", s), next: kit.fill("평점·리뷰 수·고용 횟수로 2~3명을 짧게 비교해 보여 줘요. 여러 고수에게 견적을 받으려면 soomgo_prepare_request로 요청서를 써요.", s), screen: s.__screen }
}
