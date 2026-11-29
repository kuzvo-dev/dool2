/**
 * 빈 객실 찾기: 지역(또는 휴양림 이름)·들어가는 날·나오는 날·인원으로 자연휴양림 빈 객실(숙박시설)을 찾아 휴양림 이름·객실 이름·정원·1박 요금·예약 가능 여부를 정리한다. 조회 화면은 로그인 없이 열리지만, 이 사이트는 지역·날짜를 화면에서 골라야 하고 대기열(넷퍼넬)이 있어 열어 둔 탭에서 브라우저 도구로 이어서 한다. 예약(결제)은 로그인이 필요하다: foresttrip_prepare_booking.
 * @draft converted from v1 skills/foresttrip/tools.json "search" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.region] 지역 (서울/인천/경기 | 충북 | 대전/충남 | 전북 | 전남/광주 | 강원 | 대구/경북 | 부산/경남 | 제주)
 * @param {string} [args.forest] 휴양림 이름 일부 (예: 유명산). 있으면 지역보다 먼저
 * @param {string} args.check_in 들어가는 날 YYYY-MM-DD
 * @param {string} args.check_out 나오는 날 YYYY-MM-DD
 * @param {number} [args.people] 인원 (기본 2)
 */
async function search(args = {}) {
  const s = kit.scope(args, {"people":2})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.foresttrip.go.kr/main.do?hmpgId=FRIP", s))
  screen = undefined
  screen = await kit.waitFor(page, "날짜선택|조회하기")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "날짜선택|조회하기", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  return { handoff: kit.fill("숲나들e 첫 화면이에요. 위쪽 조회 칸에서 지역 '{{region}}'(휴양림 이름 '{{forest}}'가 있으면 그 이름으로 검색해 고름)을 고르고, 날짜 칸 달력에서 {{check_in}}~{{check_out}}을, 인원을 {{people}}명으로 맞춘 뒤 '조회하기'를 눌러요. 대기 화면(접속 대기)이 나오면 끝날 때까지 기다려요. 결과에서 예약할 수 있는 객실만 휴양림·객실 이름·정원·1박 요금으로 3~5개 정리해요. 없으면 그렇다고 알리고 다른 날짜·지역을 권해요. 예약 버튼은 누르지 않아요. 로그인하라는 안내가 나오면 연결 전엔 connect_ask('foresttrip').", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
