/**
 * 티켓 보기: 로그인한 사용자의 티켓링크 예매 내역을 본다. '일요일 티켓 어디 있어?'에 쓴다. 공연·경기 이름·날짜·시각·장소·좌석·매수·예매 상태를 정리한다. 예매 취소는 하지 않는다(취소는 사용자 승인 뒤 브라우저 도구로).
 * @draft converted from v1 skills/ticketlink/tools.json "tickets" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function tickets(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ticketlink.co.kr/my/reserve/gate/list", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "예매내역|예매 내역|번째 배너로 변경|로그인")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "번째 배너로 변경|PAYCO 아이디로 로그인|로그인이 필요")) return kit.stop("티켓링크 로그인이 필요해요. 연결하면 예매 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("티켓링크 예매확인/취소 화면이에요. 예매 내역에서 다가오는 것부터 줄마다 공연·경기 이름·날짜·시각·장소·좌석·매수·상태를 읽어 정리해요. 예매 번호는 끝 4자리만 보여 줘요. 화면이 비어 있거나 홈·로그인 창으로 가면 로그인이 안 된 것: connect_ask('ticketlink')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요). 예매 취소 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
