/**
 * 주문·배송 확인: 로그인(연결)해야 된다. 유니클로 마이 페이지를 열어 '구매 내역'에서 최근 주문의 주문일·상품·색상·사이즈·결제 금액·받는 방법(택배·매장 픽업)·지금 상태(결제 완료·출고 준비·배송 중·배송 완료·픽업 가능)를 읽어 정리한다. '주문한 거 언제 와?'에 먼저 쓴다.
 * @draft converted from v1 skills/uniqlo/tools.json "orders" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {number} [args.count] 최근 주문 몇 건까지 (기본 3)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"count":3})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.uniqlo.com/kr/ko/member", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "이메일 주소\\(아이디\\)|비밀번호를 잊어버리셨나요|구매 내역|주문 내역")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "이메일 주소\\(아이디\\)|비밀번호를 잊어버리셨나요")) return kit.stop("유니클로에 로그인해야 주문 내역을 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("유니클로 마이 페이지예요. '구매 내역'(온라인 스토어)을 열어 최근 주문 {{count}}건까지 주문일·상품 이름·색상·사이즈·결제 금액·받는 방법(택배·매장 픽업)·지금 상태를 읽어 짧게 정리해요. 배송 중이면 배송 조회로 택배사와 마지막 단계만 읽어요. 취소·반품 버튼은 누르지 않아요. 주문 번호·주소·전화번호는 사용자에게 다시 말하지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
