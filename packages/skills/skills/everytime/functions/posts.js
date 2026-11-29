/**
 * 게시판 글 찾기: 우리 학교 에브리타임 게시판에서 검색어로 글을 찾아 제목·게시판·시간·공감/댓글 수·첫 줄을 정리한다. 로그인해야 한다. '이번 주 학식 후기 올라온 거 있어?'에 쓴다. 글은 읽기만 한다.
 * @draft converted from v1 skills/everytime/tools.json "posts" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 말 (예: 학식, 수강신청)
 * @param {string} [args.board] 게시판 이름 (예: 자유게시판). 없으면 전체
 */
async function posts(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://everytime.kr/", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "에브리타임 로그인|아이디/비밀번호 찾기|로그인 유지")) return kit.stop("에브리타임 게시판을 보려면 먼저 에브리타임을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("에브리타임 첫 화면(우리 학교 게시판)이에요. 위쪽 검색칸에 '{{keyword}}'를 넣어 전체 게시판에서 찾고, 최근 글부터 제목·게시판·올린 시간·공감·댓글 수·본문 첫 줄을 10개 안쪽으로 정리해요. board('{{board}}')가 있으면 그 게시판 글만 골라요. 글쓴이는 익명 그대로 두고, 공감·댓글·쪽지·글쓰기 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('everytime')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
