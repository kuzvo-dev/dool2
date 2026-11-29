/**
 * 강의평 보기: 에브리타임 강의평에서 과목명·교수명으로 찾아 강의평 평점·과제/조모임/학점 경향·최근 강의평 몇 개를 정리한다. 로그인해야 한다. '그 교수님 수업 강의평 어때?'에 쓴다.
 * @draft converted from v1 skills/everytime/tools.json "lecture_reviews" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 과목명이나 교수명 (예: 경제학원론, 김교수)
 */
async function lecture_reviews(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://everytime.kr/lecture/search?keyword={{keyword|url}}", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "에브리타임 로그인|아이디/비밀번호 찾기|로그인 유지")) return kit.stop("에브리타임 강의평을 보려면 먼저 에브리타임을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("에브리타임 강의평 검색 결과('{{keyword}}')예요. 맞는 과목(교수명이 함께 왔으면 그 교수)을 열어 평균 평점, 과제·조모임·학점 비율·출결 같은 요약, 최근 강의평 3~5개의 핵심(학기와 함께)을 정리해요. 여러 개가 맞으면 과목·교수·평점 목록을 먼저 보여 줘요. 강의평 쓰기·시험정보 열람에 포인트가 드는 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('everytime')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
