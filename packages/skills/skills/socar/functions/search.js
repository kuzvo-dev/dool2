/**
 * 빌릴 차 찾기: 로그인 없이 된다. 동네·역·공항 이름과 빌릴 시간(시작·끝)으로 근처 쏘카존마다 그 시간에 빌릴 수 있는 차(차 이름·차종·연료·인원·대여료 원)를 돌려준다. 이미 예약된 차는 빠진다. 대여료는 대여 시간 전체 요금이고 주행요금(30km 넘으면 km당)·보험 선택은 따로다. 예약하려면 고른 차의 zone_id와 car_class(cars와 같은 순서)를 socar_prepare_booking에 넘긴다.
 * @draft converted from v1 skills/socar/tools.json "search" (v1 status: 검증됨(2026-11-17, 강남역 토 09~13시: 쏘카존별 빌릴 수 있는 차·대여료)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.place 빌릴 곳: 동네·역·공항 이름 (예: 강남역, 제주공항, 해운대)
 * @param {string} args.start_date 빌리는 날 YYYY-MM-DD (예: 2026-11-21)
 * @param {string} args.start_time 빌리는 시각 HH:MM, 10분 단위 (예: 09:00)
 * @param {string} args.end_date 반납하는 날 YYYY-MM-DD
 * @param {string} args.end_time 반납 시각 HH:MM, 10분 단위 (예: 13:00)
 * returns zones: list 빌릴 수 있는 차가 있는 쏘카존 (가까운 순)
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.socar.kr/rentacar?q={{place|url}}&start={{start_date}}T{{start_time}}%2B09:00&end={{end_date}}T{{end_time}}%2B09:00", s))
  screen = undefined
  screen = await kit.waitFor(page, "쏘카존에서 타기|검색 결과가 없|찾을 수 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "쏘카존에서 타기|검색 결과가 없|찾을 수 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await read()
  // v1 also waited for the list "section[id^='zone-']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "section[id^='zone-']:has(a[href*='/rentacar/checkout'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["zones"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { zones: kit.value("{{zones}}", s), next: kit.fill("가까운 쏘카존 2~3곳에서 빌릴 수 있는 차와 대여료를 짧게 보여 주고 고르게 해요(주행요금·보험은 따로라고 알려요). 비었으면 그 시간엔 근처에 빈 차가 없다고 말하고 시간이나 장소를 바꿔 볼지 물어요. 예약하려면 socar_prepare_booking에 zone_id·car_class와 같은 시간을.", s), screen: s.__screen }
}
