/**
 * 시간표 확인: 에브리타임 내 시간표(이번 학기 과목·요일·시간·강의실)를 읽는다. 로그인해야 한다. '오늘 공강 몇 시부터야?', '내일 첫 수업 몇 시야?'에 쓴다. day를 주면 그 요일만 정리한다.
 * @draft converted from v1 skills/everytime/tools.json "timetable" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.day] 요일 (없으면 오늘) (월 | 화 | 수 | 목 | 금 | 토 | 일)
 */
async function timetable(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://everytime.kr/timetable", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "에브리타임 로그인|아이디/비밀번호 찾기|로그인 유지")) return kit.stop("에브리타임 시간표를 보려면 먼저 에브리타임을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("에브리타임 시간표 화면이에요. 이번 학기 기본 시간표의 수업을 과목·요일·시작~끝 시간·강의실로 읽어요. day('{{day}}')가 있으면 그 요일만, 없으면 오늘 요일 기준으로 정리하고, 공강(수업 사이 빈 시간)을 물으면 수업 사이 빈 시간대를 계산해 알려 줘요. 시간표를 고치거나 과목을 추가·삭제하지 않아요. 로그인 화면이 나오면 connect_ask('everytime')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
