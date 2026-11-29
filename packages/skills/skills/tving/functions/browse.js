/**
 * 분류별 작품 보기: 로그인 없이 된다. 티빙 분류 화면(드라마·예능·영화·애니)을 열어 묶음(예: 실시간 인기 예능, 지금 방영 중인 예능, 따끈한 최신회차 모음)마다 작품 이름과 작품 번호를 돌려준다. '이번 주말 몰아볼 예능', '새로 올라온 드라마'에 쓴다. 자세한 정보는 tving_content.
 * @draft converted from v1 skills/tving/tools.json "browse" (v1 status: 검증됨(2026-11-18, 예능·드라마 묶음, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.category 분류: drama 드라마, entertainment 예능, movie 영화, animation 애니 (drama | entertainment | movie | animation)
 * @param {string} [args.section] 묶음 이름 일부로 좁히기 (예: 인기, 방영 중, 최신). 비우면 전체
 * returns sections: list 화면의 묶음
 */
async function browse(args = {}) {
  const s = kit.scope(args, {"category":"drama","section":""})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tving.com/{{category}}", s))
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
  // v1 slept 1000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "section[data-band-name]:has(a[href^=\"/contents/\"])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["sections"] = kit.filterRows(kit.pick(s, "rows"), "section", "contains", kit.fill("{{section}}", s))
  return { sections: kit.value("{{sections}}", s), next: kit.fill("부탁에 맞는 묶음에서 3~5편을 이름으로 보여 줘요. 자세히 보려면 tving_content에 content_ids의 번호를 넘겨요.", s), screen: s.__screen }
}
