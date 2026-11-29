/**
 * 캠핑장 빈자리 찾기: 로그인 없이 된다. 지역·캠핑장 이름·테마(예: 양평, 가평 글램핑, 애견 캠핑)로 그 날짜·인원에 캠핑장을 찾아 캠핑장마다 이름·캠핑장 id·한 줄 소개·지역·캠핑로그 수·사이트 목록(사이트 이름·1박 가격, 바로 앞 줄에 '예약 마감'·'인원 초과'가 있으면 그 사이트는 못 고름)·링크를 돌려준다. 날짜는 한국 시간 0시의 밀리초 값으로 넣는다(아래 칸 설명). 첫 화면 10곳 안팎이다. 예약하려면 camfit_prepare_booking에 camp_id를 넘긴다.
 * @draft converted from v1 skills/camfit/tools.json "search" (v1 status: 검증됨(2026-11-17, 양평 날짜·인원별 캠핑장·사이트 가격·마감 표시)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 지역·캠핑장 이름·테마 (예: 양평, 가평 글램핑, 포천 카라반)
 * @param {number} args.start_ms 입실 날짜(한국 0시)의 밀리초. 2026-11-28은 1795791600000, 하루 늘 때마다 86400000을 더한다
 * @param {number} args.end_ms 퇴실 날짜(한국 0시)의 밀리초. 1박이면 start_ms + 86400000
 * @param {number} [args.adults] 성인 인원 (기본 2)
 * @param {number} [args.kids] 어린이 인원 (기본 0)
 * returns camps: list 캠핑장
 */
async function search(args = {}) {
  const s = kit.scope(args, {"adults":2,"kids":0})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://camfit.co.kr/search/result?keyword={{keyword|url}}&startTimestamp={{start_ms}}&endTimestamp={{end_ms}}&adultCnt={{adults}}&teenCnt=0&childCnt={{kids}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "총 \\d+개|검색 결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "총 \\d+개|검색 결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없")) return kit.stop("'{{keyword}}'(으)로는 캠핑장이 안 나와요. 지역 이름(예: 가평, 포천)으로 다시 찾아볼까요?", s, {})
  screen = await read()
  // v1 also waited for the list "div:has(> a[href*='/camp/'])"; read the screen instead
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "div:has(> a[href*='/camp/'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["camps"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { camps: kit.value("{{camps}}", s), next: kit.fill("'예약 마감'·'인원 초과'가 안 붙은 사이트가 있는 곳 2~3곳을 사이트 이름·가격과 함께 짧게 보여 주고 고르게 해요. 예약하려면 camfit_prepare_booking에 camp_id·날짜·인원·사이트 이름을 넘겨요.", s), screen: s.__screen }
}
