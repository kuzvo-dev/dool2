/**
 * 티켓 보기: 로그인한 사용자의 롯데시네마 예매 내역을 본다. '내 영화 몇 관이야?', '오늘 밤 티켓'에 쓴다. 영화·극장·관·날짜·시각·좌석을 정리한다. 예매 취소는 하지 않는다(취소는 사용자 승인 뒤 브라우저 도구로).
 * @draft converted from v1 skills/lotte-cinema/tools.json "tickets" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function tickets(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lottecinema.co.kr/NLCHS/MyCinema/TicketingOrderList?mTab=1&sTab=1", s))
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "회원가입 없이 이용 가능")) return kit.stop("롯데시네마 로그인이 필요해요. 연결하면 예매 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("롯데시네마 예매/구매 내역 화면이에요. 예매 내역 탭에서 다가오는 상영부터 줄마다 영화·극장·상영관·날짜·시작 시각·좌석·인원을 읽어 정리해요. 예매 번호는 끝 4자리만 보여 줘요. 예매 취소 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
