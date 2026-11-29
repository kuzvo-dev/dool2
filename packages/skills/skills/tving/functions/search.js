/**
 * 작품 찾기: 로그인 없이 된다. 티빙에서 작품 이름·출연자·주제어로 시리즈(드라마·예능)와 영화를 찾아 이름과 작품 번호를 돌려준다. 영화 줄은 검색어와 비슷한 추천도 섞여 있다. 줄거리·출연·회차는 tving_content에 content_id를 넘긴다.
 * @draft converted from v1 skills/tving/tools.json "search" (v1 status: 검증됨(2026-11-18, 시리즈·영화 검색, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 작품 이름·출연자·주제어 (예: 환승연애, 유재석, 연애)
 * returns series: list 시리즈(드라마·예능) 검색 결과
 * returns movies: list 영화 검색 추천
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tving.com/search?keyword={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "고객센터")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "고객센터", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  await page.press("PageDown")
  screen = undefined
  // v1 slept 800 ms here; the sandbox has no timers, the next read polls instead
  await page.press("PageDown")
  screen = undefined
  // v1 slept 800 ms here; the sandbox has no timers, the next read polls instead
  screen = await read()
  // v1 also waited for the list "section[data-band-name] a[href^=\"/contents/\"]"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "section[data-band-name*=\"시리즈\"] a[href^=\"/contents/\"]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["series"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted "section[data-band-name*=\"영화\"] a[href^=\"/contents/\"]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["movies"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { series: kit.value("{{series}}", s), movies: kit.value("{{movies}}", s), next: kit.fill("찾던 작품이 맞는지 이름 몇 개로 물어요. 자세한 정보는 tving_content, 찜은 tving_wishlist. 어디서 볼 수 있는지 물으면 watcha_search·netflix_browse 결과도 함께 봐요.", s), screen: s.__screen }
}
