/**
 * 차트 보기: 로그인 없이 된다. 멜론 차트(기본 TOP100 실시간, 또는 일간·주간·월간·HOT100)를 순위대로 돌려준다: 순위·곡·가수·앨범·순위 변화(예: 2단계 상승, 순위 진입)·곡 번호. '오늘 TOP 100에 새로 들어온 곡', '요즘 1위 뭐야'에 쓴다. 기준 시각은 chart_time. 곡을 더 찾으려면 melon_search, 플레이리스트에 담으려면 melon_prepare_playlist.
 * @draft converted from v1 skills/melon/tools.json "chart" (v1 status: 검증됨(2026-11-18, TOP100·일간 순위, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.period] 차트 종류. 비우면 TOP100 실시간(1시간마다), day 일간, week 주간, month 월간, hot100 HOT100(발매 100일 안의 곡) (day | week | month | hot100)
 * @param {number} [args.limit] 몇 위까지 (기본 30, 최대 100)
 * returns chart_time: string 차트 기준 날짜·시각
 * returns songs: list 순위대로
 */
async function chart(args = {}) {
  const s = kit.scope(args, {"limit":30})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.melon.com/chart/{{#period}}{{period}}/{{/period}}index.htm", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "tr.lst50"; read the screen instead
  screen = screen || (await read())
  s["when"] = kit.find(screen, {"time":"(\\d{4}\\.\\d{2}\\.\\d{2}(?:\\s*~\\s*\\d{4}\\.\\d{2}\\.\\d{2})?(?:\\s+\\d{1,2}:\\d{2})?)"})
  screen = screen || (await read())
  // v1 extracted "tr.lst50, tr.lst100" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["songs"] = kit.mapRows(kit.pick(s, "rows"), {"rank":"rank","title":"title","image":"image","artist":"artist","album":"album","change":"change","song_id":"song_id","link":"{{#song_id}}https://www.melon.com/song/detail.htm?songId={{song_id}}{{/song_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { chart_time: kit.value("{{when.time}}", s), songs: kit.value("{{songs}}", s), next: kit.fill("1~10위나 사용자가 물은 부분(새로 들어온 곡은 change가 '순위 진입'인 줄)만 짧게 보여 줘요. 담아 달라고 하면 melon_prepare_playlist에 song_id를 넘겨요.", s), screen: s.__screen }
}
