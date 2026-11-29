/**
 * 예약 내역: 로그인한 사용자의 서울시 공공서비스예약 내역(예약·추첨 신청)을 본다. '이번 달 예약한 거 뭐 있어?'에 쓴다. 서비스·장소·이용 날짜·시간·상태(예약완료·결제대기·당첨·낙첨)·결제 기한을 정리한다. 취소는 하지 않는다.
 * @draft converted from v1 skills/seoul-yeyak/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://yeyak.seoul.go.kr/web/reservation/selectPageListReserveStatus.do", s))
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "비정상 접근이 감지되어")) return kit.stop("서울시 공공서비스예약이 지금 이 브라우저의 접속을 막았어요(비정상 접근 차단). 잠시 뒤 다시 해 주세요.", s, { blocked: true })
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|통합회원 로그인|로그인 후 이용")) return kit.stop("서울시 공공서비스예약 로그인이 필요해요. 연결하면 예약 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("서울시 공공서비스예약 나의 예약내역이에요. 최근 것부터 줄마다 서비스 이름·장소·이용 날짜·시간·상태·결제 기한을 읽어 정리하고, 결제 대기면 기한을 강조해요. 취소·결제 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
