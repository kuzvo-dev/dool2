/**
 * 포인트·쿠폰 보기: 로그인(연결)해야 된다. 에이블리 포인트 화면에서 지금 쓸 수 있는 포인트와 곧 사라지는 포인트를, 쿠폰 화면에서 쓸 수 있는 쿠폰(이름·할인·최소 주문 금액·쓸 수 있는 쇼핑몰·마감일)을 읽어 정리한다. '내 포인트 얼마나 있어?', '쓸 쿠폰 있어?'에 쓴다.
 * @draft converted from v1 skills/ably/tools.json "benefits" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function benefits(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://m.a-bly.com/points", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "이메일로 로그인하기|카카오로 3초|사용 가능|소멸 예정")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "이메일로 로그인하기|카카오로 3초 만에 시작하기|Apple로 계속하기")) return kit.stop("에이블리에 로그인해야 포인트와 쿠폰을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("에이블리 포인트 화면이에요. 지금 쓸 수 있는 포인트와 이번 달 사라질 포인트(날짜)를 읽어요. 다음으로 https://m.a-bly.com/coupons 를 열어 쓸 수 있는 쿠폰마다 이름·할인(원이나 %)·최소 주문 금액·쓸 수 있는 쇼핑몰·마감일을 읽고 마감이 가까운 순으로 짧게 정리해요. 쿠폰 받기·뽑기·포인트 모으기 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
