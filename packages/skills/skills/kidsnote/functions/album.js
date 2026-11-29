/**
 * 앨범 사진 보기: 키즈노트 앨범에서 최근(또는 그 주) 올라온 앨범 제목·날짜·사진 수를 정리하고 사진을 열어 보여 줄 수 있게 한다. 로그인해야 한다. '이번 주 사진 보여 줘'에 쓴다.
 * @draft converted from v1 skills/kidsnote/tools.json "album" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.since] 이 날짜 이후 앨범 YYYY-MM-DD (없으면 최근 7일)
 * @param {string} [args.child] 아이 이름 (아이가 여럿일 때만). 없으면 첫 아이
 */
async function album(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kidsnote.com/service", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|로그인 상태 유지")) return kit.stop("키즈노트 앨범을 보려면 먼저 키즈노트를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("키즈노트 서비스 화면이에요. 아이가 여럿이면 '{{child}}'(없으면 첫 아이)를 고르고 '앨범'으로 가요. since({{since}}, 없으면 최근 7일) 이후 앨범을 날짜·제목·사진 수로 정리하고, 사용자가 보고 싶다고 하면 그 앨범을 열어 둔 채 알려 줘요(사진 저장·내려받기는 사용자가 원할 때만). 댓글은 쓰지 않아요. 로그인 화면이 나오면 connect_ask('kidsnote')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
