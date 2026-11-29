/**
 * 작품 찾기: 로그인 없이 된다. 왓챠에서 작품 이름·사람·주제어로 영화·시리즈를 찾아 이름·종류(영화/시리즈)·감독·연도·작품 번호와, 맞는 태그(예: 로맨스 구독 태그)의 번호를 돌려준다. '구독으로 볼 수 있는 로맨스'처럼 분위기·장르로 찾을 때는 tags의 tag_id를 watcha_tag에 넘긴다. 별점·상영 시간은 watcha_content.
 * @draft converted from v1 skills/watcha/tools.json "search" (v1 status: 검증됨(2026-11-18, 작품·태그 검색, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 작품 이름·배우·감독·주제어 (예: 로맨스, 미국 드라마, 이선균)
 * returns titles: list 찾은 작품
 * returns tags: list 맞는 태그
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://watcha.com/ko/search?query={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "a[href*=\"/contents/\"] img, a[href*=\"/tag?\"]"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[href*=\"/contents/\"]:has(img)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["titles"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted "a[href*=\"/tag?\"]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["tags"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { titles: kit.value("{{titles}}", s), tags: kit.value("{{tags}}", s), next: kit.fill("찾던 작품이 맞는지 이름·연도로 물어요. 분위기·장르로 찾는 중이면 '구독' 태그의 tag_id를 watcha_tag에 넘겨요. 어디서 볼 수 있는지 물으면 tving_search·netflix_browse 결과도 함께 봐요.", s), screen: s.__screen }
}
