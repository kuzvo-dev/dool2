/**
 * 주문 내역·인도장 확인: 로그인(연결)해야 된다. 신세계인터넷면세점 마이페이지를 열어 주문 내역에서 최근 주문의 주문일·상품·결제 금액(달러·원)·출국일·출국 공항·인도장 위치·지금 상태(결제 완료·인도 대기·인도 완료·취소)를 읽어 정리한다. '인도장 어디야?'에 먼저 쓴다. 쿠폰을 물으면 같은 마이페이지의 쓸 수 있는 쿠폰(할인·최소 금액·마감일)도 읽는다.
 * @draft converted from v1 skills/shinsegae-dfs/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 * @param {boolean} [args.with_coupons] 쿠폰도 함께 볼지 (예: '이번 주문에 쓸 쿠폰 있어?'면 true)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3,"with_coupons":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ssgdfs.com/kr/mypage/initMypageMain", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "아이디를 입력해 주세요|휴대폰 간편로그인|주문|마이페이지")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "아이디를 입력해 주세요|휴대폰 간편로그인|로그인 상태 유지")) return kit.stop("신세계인터넷면세점에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("신세계인터넷면세점 마이페이지예요. '주문내역'을 열어 최근 주문 {{count}}건까지 주문일·상품·결제 금액(달러·원)·출국일·출국 공항·인도장 위치·지금 상태를 읽어 짧게 정리해요. 인도장은 공항·터미널과 층·위치까지 화면에 적힌 그대로 알려 줘요. with_coupons가 {{with_coupons}}이면(true) 쿠폰함에서 쓸 수 있는 쿠폰(이름·할인·최소 금액·마감일)도 읽어요. 쿠폰 받기·주문 취소·출국 정보 바꾸기 버튼은 누르지 않아요. 주문 번호·여권 번호·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
