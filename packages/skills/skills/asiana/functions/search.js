/**
 * 항공편 찾기: 로그인 없이 된다(조회 화면은 로그인 없이 열린다). 출발·도착 공항 코드와 가는 날(·오는 날)·인원으로 아시아나항공 항공편을 찾아 편명·출발/도착 시각·운임 종류별 가격·남은 좌석을 정리한다. 이 사이트는 날짜를 달력으로만 고를 수 있어 열어 둔 탭에서 브라우저 도구로 조회를 이어서 한다. 예매하려면 asiana_prepare_booking. 여러 항공사 가격 비교·최저가·시간대 찾기는 naver_flight_search로 먼저 한 번에 보고, 이 도구는 이 항공사 화면을 직접 봐야 할 때(예매 직전 확인) 쓴다.
 * @draft converted from v1 skills/asiana/tools.json "search" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.from 출발 공항 코드 3글자 (예: GMP 김포, ICN 인천, PUS 김해, CJU 제주)
 * @param {string} args.to 도착 공항 코드 3글자 (예: CJU 제주, KIX 오사카, NRT 도쿄 나리타, HAN 하노이)
 * @param {string} args.date 가는 날 YYYY-MM-DD (예: 2026-11-27)
 * @param {string} [args.return_date] 오는 날 YYYY-MM-DD. 편도면 비운다
 * @param {number} [args.adults] 어른 수 (기본 1)
 * @param {number} [args.children] 어린이 수
 */
async function search(args = {}) {
  const s = kit.scope(args, {"adults":1,"children":0})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://flyasiana.com/C/KR/KO/menu/id/CM201802220000728255", s))
  screen = undefined
  screen = await kit.waitFor(page, "항공권 조회|출발지")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "항공권 조회|출발지", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  return { handoff: kit.fill("아시아나항공 항공권 예약 화면이에요. 왕복/편도 탭에서 오는 날이 있으면 왕복, 없으면 편도을 고르고, 출발지 칸에 {{from}}을 입력해 나온 공항을 고르고, 도착지도 {{to}}로 같은 방법으로 골라요. 날짜 달력에서 {{date}}(왕복이면 {{return_date}}도)을 고르고 인원을 어른 {{adults}}명·어린이 {{children}}명으로 맞춘 뒤 '항공권 조회'을 눌러요. 결과에서 편마다 출발/도착 시각·편명·운임 종류별 가격·남은 좌석(보이면)·매진을 읽어 2~4편을 짧게 정리해요. 운항편이 없으면 그렇다고 알려요. 로그인 화면이 나오면 연결 전엔 connect_ask('asiana'). 결과 화면에서 운임을 고르거나 다음으로 가지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
