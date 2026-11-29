/**
 * 알림장 확인: 키즈노트 알림장(선생님이 쓴 오늘 하루·식사·낮잠·건강·배변 기록과 사진 수)을 읽어 정리한다. 로그인해야 한다. '오늘 낮잠 얼마나 잤대?', '어제 알림장 뭐래?'에 쓴다. date를 주면 그날 것을 찾는다.
 * @draft converted from v1 skills/kidsnote/tools.json "reports" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.date] 날짜 YYYY-MM-DD (없으면 가장 최근)
 * @param {string} [args.child] 아이 이름 (아이가 여럿일 때만). 없으면 첫 아이
 */
async function reports(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kidsnote.com/service", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|로그인 상태 유지")) return kit.stop("키즈노트 알림장을 보려면 먼저 키즈노트를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("키즈노트 서비스 화면이에요. 아이가 여럿이면 '{{child}}'(없으면 첫 아이)를 고르고 '알림장'으로 가요. date({{date}}, 없으면 가장 최근) 알림장을 열어 선생님 글 요약과 식사·낮잠(시간)·건강/체온·배변·투약 기록, 사진 수를 정리해요. 사용자가 물은 것(예: 낮잠)이 있으면 그걸 먼저 답해요. 댓글·답장은 쓰지 않아요. 로그인 화면이 나오면 connect_ask('kidsnote')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
