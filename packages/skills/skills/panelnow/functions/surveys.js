/**
 * 설문 찾기: 로그인 없이 된다. 패널나우 설문조사 목록(설문 종류·제목·설문 번호·응답 시간·적립 일정·포인트)을 돌려준다. 연결(로그인)한 상태면 같은 화면이 '내게 온 설문'으로 바뀌어 내가 참여할 수 있는 설문이 나온다. '포인트 바로 들어오는 설문 있어?', 매일 저녁 새 설문 확인에 쓴다. 설문 응답은 본인 의견이라 두리가 대신 답하지 않는다(이 도구는 고르고 알리기까지).
 * @draft converted from v1 skills/panelnow/tools.json "surveys" (v1 status: 검증됨(2026-11-18, 로그인 전 설문 목록 6개: 종류·번호·시간·포인트)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.kind] 설문 종류로 거르기 (예: 일반 조사, 보너스 조사, 기본 조사). 없으면 전체
 * returns surveys: list 설문
 */
async function surveys(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.panelnow.co.kr/survey", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "div.survey-item"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "div.survey-item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["surveys"] = kit.filterRows(kit.pick(s, "found"), "kind", "contains", kit.fill("{{kind}}", s))
  return { surveys: kit.value("{{surveys}}", s), next: kit.fill("포인트가 크고 시간이 짧은 것, '실시간 적립'인 것을 먼저 짧게 알려 줘요. 설문 응답은 본인 의견이라 두리가 대신 답하지 않아요(고르고 알리기까지가 두리 몫이에요). 연결 전이면 '기본 조사'를 마쳐야 다른 설문에 참여할 수 있다고 알려 줘요.", s), screen: s.__screen }
}
