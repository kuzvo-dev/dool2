/**
 * 남은 데이터: 이번 달 남은 데이터·음성·문자(기본 제공량·쓴 양·남은 양)를 T world '나의 잔여 데이터/통화'에서 읽는다. 로그인해야 한다. '데이터 얼마나 남았어?'에 쓴다. 요금은 skt_bill.
 * @draft converted from v1 skills/skt/tools.json "usage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function usage(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tworld.co.kr/web/myt-data/balance", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "T ID|로그인해 보세요|잔여|요금|가입")
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "T ID로 T world에|로그인해 보세요|비밀번호 마스킹|아이디 찾기|비밀번호 찾기")) return kit.stop("SK텔레콤 남은 데이터를 보려면 먼저 T world를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("T world '나의 잔여 데이터/통화' 화면이에요. 회선이 여럿이면 사용자가 말한 번호(모르면 대표 회선)를 골라요. 데이터·음성·문자마다 기본 제공량·쓴 양·남은 양을 읽고, 테더링/공유·가족 데이터가 따로 있으면 함께 적어 '데이터 ○GB 남음 / 기본 ○GB'처럼 정리해요. 리필·선물·충전은 누르지 않아요. 로그인 화면이 나오면 connect_ask('skt')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
