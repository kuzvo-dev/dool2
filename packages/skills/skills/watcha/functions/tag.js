/**
 * 태그로 작품 보기: 로그인 없이 된다. 왓챠 태그(예: 로맨스, 로맨틱 코미디) 화면을 열어 그 태그의 작품 이름과 번호를 돌려준다. 구독 태그면 구독으로 볼 수 있는 작품이다. 태그 번호는 watcha_search의 tags에서 (예: 266015 로맨스, 260635 로맨틱 코미디). 별점·상영 시간을 보려면 watcha_content.
 * @draft converted from v1 skills/watcha/tools.json "tag" (v1 status: 검증됨(2026-11-18, 태그 작품 목록, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.tag_id 태그 번호 (예: 266015)
 * returns titles: list 태그의 작품
 */
async function tag(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://watcha.com/ko/tag?ids={{tag_id}}&domain=video", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[aria-label][href*=\"/contents/\"]"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[aria-label][href*=\"/contents/\"]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["titles"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { titles: kit.value("{{titles}}", s), next: kit.fill("이름으로 5편 안팎을 보여 줘요. 별점·상영 시간으로 고르려면 후보 몇 편만 watcha_content로 봐요.", s), screen: s.__screen }
}
