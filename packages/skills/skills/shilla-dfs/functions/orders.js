/**
 * 주문 내역·인도장 확인: 로그인(연결)해야 된다. 신라인터넷면세점 주문 내역 화면을 열어 최근 주문의 주문일·상품·결제 금액(달러·원)·출국일·출국 공항·인도장 위치·지금 상태(결제 완료·인도 대기·인도 완료·취소)를 읽어 정리한다. '어디 인도장에서 받아?'에 먼저 쓴다. 적립금을 물으면 같은 마이페이지의 적립금·사라질 적립금(날짜)도 읽는다.
 * @draft converted from v1 skills/shilla-dfs/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 * @param {boolean} [args.with_points] 적립금도 함께 볼지 (예: '사라지는 적립금 있어?'면 true)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3,"with_points":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.shilladfs.com/estore/kr/ko/my-account/orders", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "로그인이 필요한 서비스|아이디 저장|주문일|인도장")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "로그인이 필요한 서비스|아이디 저장|비밀번호 찾기")) return kit.stop("신라인터넷면세점에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("신라인터넷면세점 주문 내역 화면이에요. 최근 주문 {{count}}건까지 주문일·상품·결제 금액(달러·원)·출국일·출국 공항·인도장 위치·지금 상태를 읽어 짧게 정리해요. 인도장은 공항·터미널과 층·위치까지 화면에 적힌 그대로 알려 줘요. with_points가 {{with_points}}이면(true) 마이페이지의 적립금·이번 달 사라질 적립금과 날짜도 읽어요. 주문 취소·출국 정보 바꾸기 버튼은 누르지 않아요. 주문 번호·여권 번호·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
