/**
 * 메일 찾기: 네이버 메일에서 검색어로 메일을 찾아 보낸 사람·제목·날짜·핵심 내용(금액·송장번호·첨부)을 정리한다. 로그인해야 한다. '어제 받은 영수증 찾아 줘'에 쓴다. (공식 연동 전 웹 화면 기준)
 * @draft converted from v1 skills/naver-mail/tools.json "search" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.query 찾을 말 (예: 영수증, 보낸 사람 이름)
 * @param {string} [args.since] 이 날짜 이후만 YYYY-MM-DD
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://mail.naver.com/", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인 상태 유지|IP 보안|비밀번호 찾기")) return kit.stop("네이버 메일을 찾으려면 먼저 네이버 메일을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("네이버 메일 받은메일함이에요. 위 '메일 검색' 칸에 '{{query}}'를 넣어 찾고(since {{since}}가 있으면 그 날짜 이후만), 최근 것부터 10개 안쪽으로 보낸 사람·제목·날짜를 나열해요. 사용자가 찾는 것(영수증 금액·주문번호·송장번호·첨부 이름)은 메일을 열어 뽑아요. 메일을 지우거나 이동·답장하지 않아요. 로그인 화면이 나오면 connect_ask('naver-mail')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
