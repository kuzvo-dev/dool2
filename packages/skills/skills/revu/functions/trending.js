/**
 * 인기 체험단: 로그인 없이 된다. 레뷰 첫 화면의 '지금 신청 급상승' 체험단(전 분야)을 돌려준다: 캠페인 이름·제공 내역·남은 기간·신청자 수/모집 인원·캠페인 번호. 검색어·지역·분야로 찾기는 레뷰가 로그인을 요구해서 revu_search(연결 필요).
 * @draft converted from v1 skills/revu/tools.json "trending" (v1 status: 검증됨(2026-11-17, 첫 화면 급상승 목록)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns campaigns: list 체험단
 */
async function trending(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.revu.net/", s))
  screen = undefined
  screen = await kit.waitFor(page, "지금 신청 급상승")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "지금 신청 급상승", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  // v1 slept 1200 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "a[href*='/campaign/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["picked"] = kit.filterRows(kit.pick(s, "found"), "applicants", "has", kit.fill("", s))
  s["campaigns"] = kit.mapRows(kit.pick(s, "picked"), {"name":"name","image":"image","offer":"offer","deadline":"deadline","applicants":"applicants","seats":"seats","campaign_id":"campaign_id","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { campaigns: kit.value("{{campaigns}}", s), next: kit.fill("제공 내역·남은 기간·경쟁률(신청/모집)로 2~4개를 보여 줘요. 신청하려면 revu_apply, 지역·검색어로 찾으려면 revu_search(로그인 필요).", s), screen: s.__screen }
}
