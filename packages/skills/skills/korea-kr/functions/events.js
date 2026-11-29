/**
 * 진행 중인 정부 이벤트: 로그인 없이 된다. 정책브리핑(korea.kr) '진행 중인 이벤트' 게시판의 정부 부처·청 이벤트(퀴즈·공모전·참여 이벤트·기자단 모집)를 기간과 이벤트 누리집 주소와 함께 돌려준다. '공공기관 퀴즈·이벤트 응모', '정부 이벤트 뭐 있어'에는 기사 검색 말고 이것을 먼저 쓴다. 참여 대상·경품·응모 방법은 목록에 없으니 고른 이벤트의 link를 browser_open으로 열어 읽고, 사용자가 응모까지 부탁했으면 되는 것은 직접 응모한다(이름·연락처를 넘기는 응모는 승인을 받는다).
 * @draft converted from v1 skills/korea-kr/tools.json "events" (v1 status: 검증됨(2026-11-26, 진행 중 이벤트 12개 목록 — 제목·기간·누리집 주소·사진, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.keyword] 제목에 든 말로 거르기 (예: 퀴즈). 비우면 전부
 * returns events: list 진행 중인 이벤트 (마감 가까운 순)
 */
async function events(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.korea.kr/etc/byulBeforeList.do?period=ing", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list ".list_type.event li"; read the screen instead
  screen = screen || (await read())
  // v1 extracted ".list_type.event li" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["events"] = kit.filterRows(kit.pick(s, "all"), "title", "contains", kit.fill("{{keyword}}", s))
  return { events: kit.value("{{events}}", s), next: kit.fill("이벤트마다 link를 열어 참여 대상·경품·응모 방법을 읽고, show_list로 줄마다 이름·부처, 내가 되는지(state), 마감(date), link를 보여 준 뒤 되는 것부터 응모해요.", s), screen: s.__screen }
}
