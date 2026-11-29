/**
 * 가사로 노래 찾기: 로그인 없이 된다. 가사에 들어간 말로 멜론에서 노래를 찾는다('가사에 바다 들어간 노래', '…라는 가사 나오는 노래 뭐지?'). 곡 이름·가수·가사 일부·곡 번호를 돌려준다. 계절·분위기 같은 조건은 결과를 보고 AI가 골라 말한다.
 * @draft converted from v1 skills/melon/tools.json "lyrics" (v1 status: 검증됨(2026-11-18, 가사 검색, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.words 가사에 들어간 말 (예: 바다, 너의 의미)
 * @param {number} [args.limit] 몇 곡까지 (기본 15)
 * returns songs: list 가사가 맞는 곡
 */
async function lyrics(args = {}) {
  const s = kit.scope(args, {"limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.melon.com/search/lyric/index.htm?q={{words|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "가사 총 \\d")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "가사 총 \\d", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "가사 총 0건")) return kit.stop("'{{words}}'(이)가 들어간 가사를 멜론에서 못 찾았어요. 다른 구절로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "li:has(> dl.cntt_lyric)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["songs"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","artist":"artist","lyric":"lyric","song_id":"song_id"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { songs: kit.value("{{songs}}", s), next: kit.fill("곡·가수와 가사 한 줄을 보여 줘요. 담아 달라고 하면 melon_prepare_playlist.", s), screen: s.__screen }
}
