/**
 * 작품 정보: 로그인 없이 된다. 티빙 작품 번호로 작품 화면을 열어 이름·연도·분류·시즌 수·총 회차·출연·줄거리와 회차 목록(앞쪽)을 돌려준다. 번호는 tving_search·tving_browse에서. 보기는 이용권이 있어야 한다.
 * @draft converted from v1 skills/tving/tools.json "content" (v1 status: 검증됨(2026-11-18, 작품 정보·회차, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.content_id 작품 번호 (예: P001496087, M000280735)
 * returns name: string 작품 이름 (화면 제목, 회차 포함)
 * returns year: string 연도
 * returns seasons: string 시즌 수
 * returns episodes: string 이 시즌 총 회차
 * returns cast: string 출연
 * returns episode_list: list 회차 (앞쪽)
 * returns url: string 작품 화면 주소
 */
async function content(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tving.com/contents/{{content_id}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "[data-testid=\"content-detail-cta-button\"]"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "h1" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["head"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  s["info"] = kit.find(screen, {"year":"\\n((?:19|20)\\d{2})\\n","seasons":"(시즌 \\d+개)","episodes":"\\(총 (\\d+)화\\)","cast":"\\n출연\\n([^\\n]+)"})
  screen = screen || (await read())
  // v1 extracted "[data-testid=\"swiper-list-item\"]:has(p)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["eps"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["episode_list"] = kit.filterRows(kit.pick(s, "eps"), "aired", "has", kit.fill("", s))
  return { name: kit.value("{{head.0.name}}", s), year: kit.value("{{info.year}}", s), seasons: kit.value("{{info.seasons}}", s), episodes: kit.value("{{info.episodes}}", s), cast: kit.value("{{info.cast}}", s), episode_list: kit.value("{{episode_list}}", s), url: kit.value("https://www.tving.com/contents/{{content_id}}", s), next: kit.fill("이름·연도·출연과 최근 회차 하나를 짧게 말해요. 찜해 달라고 하면 tving_wishlist.", s), screen: s.__screen }
}
