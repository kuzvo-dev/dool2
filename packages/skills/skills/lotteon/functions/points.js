/**
 * L.POINT 확인: 마이롯데에서 쓸 수 있는 L.POINT·롯데ON 포인트·쿠폰 수를 읽는다. 로그인해야 한다. '이번 주문에 포인트 쓸 수 있어?' 같은 질문에 쓴다. 실제 사용은 주문서에서 사용자가 말한 만큼만.
 * @draft converted from v1 skills/lotteon/tools.json "points" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function points(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lotteon.com/p/mylotte/index/main", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|롯데ON 로그인")) return kit.stop("포인트를 보려면 먼저 롯데ON을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("마이롯데 화면이에요. L.POINT(사용 가능 포인트), 롯데ON 포인트·적립금, 쓸 수 있는 쿠폰 수, 곧 사라질 포인트가 있으면 그 금액과 날짜를 읽어 짧게 정리해요. 화면에 안 보이면 'L.POINT'나 '포인트' 메뉴를 눌러 읽어요(읽기만). 포인트 전환·사용 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('lotteon')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
