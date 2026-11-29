/**
 * 티켓 보기: 로그인한 사용자의 CGV 모바일 티켓(예매 내역)을 본다. '오늘 밤 티켓 어디 있어?', '내 영화 몇 관이야?'에 쓴다. 영화·극장·관·날짜·시각·좌석·예매 번호 끝자리를 정리한다. 예매 취소는 하지 않는다(취소는 사용자 승인 뒤 브라우저 도구로).
 * @draft converted from v1 skills/cgv/tools.json "tickets" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function tickets(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://cgv.co.kr/mcv/mobileTicketList", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인후 이용해 주세요|로그인 후 이용|아이디 저장")) return kit.stop("CGV 로그인이 필요해요. 연결하면 티켓을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("CGV 모바일 티켓 목록이에요. 다가오는 상영부터 줄마다 영화·극장·상영관·날짜·시작 시각·좌석·인원을 읽어 정리해요. 예매 번호는 끝 4자리만 보여 줘요. 상세가 필요하면 그 티켓만 열어 읽고, 취소 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
