/**
 * 노래 찾기: 로그인 없이 된다. 곡 이름·가수 이름으로 멜론에서 노래를 찾아 곡·가수·앨범·좋아요 수·곡 번호를 돌려준다(정확도순). 가사 한 구절로 찾으려면 melon_lyrics. 플레이리스트에 담으려면 song_id를 melon_prepare_playlist에 넘긴다.
 * @draft converted from v1 skills/melon/tools.json "search" (v1 status: 검증됨(2026-11-18, 곡 검색·결과 없음 안내, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 곡 이름이나 가수 이름 (예: 아이유, 밤양갱)
 * @param {number} [args.limit] 몇 곡까지 (기본 15)
 * returns songs: list 찾은 곡
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.melon.com/search/song/index.htm?q={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "곡 총 \\d")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "곡 총 \\d", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "곡 총 0건")) return kit.stop("멜론에서 '{{keyword}}'(으)로 찾은 노래가 없어요. 띄어쓰기나 다른 이름으로 다시 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "tbody tr:has(input[name=input_check])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["songs"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","artist":"artist","album":"album","likes":"likes","song_id":"song_id"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { songs: kit.value("{{songs}}", s), next: kit.fill("곡·가수를 몇 개 보여 주고 사용자가 찾던 곡이 맞는지 물어요. 담아 달라고 하면 melon_prepare_playlist.", s), screen: s.__screen }
}
