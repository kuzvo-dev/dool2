/**
 * 인기 책 보기: 로그인 없이 된다. 밀리의서재 밀리 랭킹(회원이 많이 담은 책, 일간)을 분야별로 돌려준다: 순위 순서대로 제목·부제·저자·분야·오디오북인지·서재에 담은 사람 수·출간일·책 번호·링크. 밀리의서재 검색은 로그인해야 돼서, 연결 전에는 이 목록에서 고르거나 millie_book으로 책 하나를 자세히 본다(완독 예상 시간 등). 검색은 millie_search(연결 필요).
 * @draft converted from v1 skills/millie/tools.json "best" (v1 status: 검증됨(2026-11-17, 종합·소설 일간 랭킹, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.category] 분야 (기본 종합) (종합 | 소설 | 경제경영 | 자기계발 | 에세이/시 | 인문/교양 | 취미/실용 | 어린이/청소년)
 * @param {number} [args.limit] 몇 권까지 (기본 10)
 * returns books: list 순위 순서대로
 */
async function best(args = {}) {
  const s = kit.scope(args, {"category":"종합","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.millie.co.kr/v4/now/millie-ranking", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[href*='/v4/book/']"; read the screen instead
  if (!(await kit.clickText(page, kit.fill("{{category}}", s)))) return kit.stop("Could not find {{category}} on the page", s)
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  // v1 read the response the page itself loads from //public/rank/millie/\?/ (pick data); see data.json
  s["found"] = s["found"] || undefined
  s["books"] = kit.mapRows(kit.pick(s, "found"), {"title":"book_name","subtitle":"subtitle","author":"author","category":"category_name","audiobook":"badge.is_audiobook","shelved":"library_take_count_all","published":"publish_date","book_id":"book_id","link":"https://www.millie.co.kr/v4/book/{{book_id}}","image":"cover_image_url"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("사용자 취향에 맞는 3~5권을 제목·저자·분야로 보여 줘요. 하루 만에 읽을 만한지 궁금하면 millie_book으로 완독 예상 시간을 봐요. 내 서재에 담으려면 millie_add_to_library(연결 필요).", s) }
}
