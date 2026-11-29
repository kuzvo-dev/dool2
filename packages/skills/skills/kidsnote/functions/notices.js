/**
 * 공지사항 챙기기: 키즈노트 원 공지사항(제목·날짜·준비물·마감일·행사 일정)을 최근 것부터 정리한다. 로그인해야 한다. '원에서 새 공지 올라왔어?', 매일 확인(새 공지 알림)에 쓴다.
 * @draft converted from v1 skills/kidsnote/tools.json "notices" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.since] 이 날짜 이후 공지 YYYY-MM-DD (없으면 최근 7일)
 */
async function notices(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kidsnote.com/service", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|로그인 상태 유지")) return kit.stop("키즈노트 공지를 보려면 먼저 키즈노트를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("키즈노트 서비스 화면이에요. '공지사항'으로 가서 since({{since}}, 없으면 최근 7일) 이후 공지를 날짜·제목으로 나열하고, 각 공지에서 준비물·회신 마감·행사 날짜·비용처럼 부모가 할 일을 한 줄로 뽑아요. 회신·동의 버튼(설문·참가 신청)은 누르지 않고 할 일로만 알려요. 로그인 화면이 나오면 connect_ask('kidsnote')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
