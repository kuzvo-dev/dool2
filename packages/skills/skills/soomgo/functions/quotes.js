/**
 * 받은 견적 보기: 로그인한 사용자가 보낸 요청서와 고수들이 보낸 견적을 본다. '받은 견적 중에 제일 괜찮은 거 골라 줘'에 쓴다. 요청서마다 고수 이름·견적 금액·평점·리뷰 수·메시지 요지를 정리해 비교한다. 고용·결제는 하지 않는다.
 * @draft converted from v1 skills/soomgo/tools.json "quotes" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function quotes(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://soomgo.com/requests/sent", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "이메일 로그인|받은 견적|요청서")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "이메일 로그인")) return kit.stop("숨고 로그인이 필요해요. 연결하면 받은 견적을 바로 비교해 드릴게요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("숨고 받은 견적 화면이에요. 진행 중인 요청서부터 열어 고수마다 이름·견적 금액(총액·단위)·평점·리뷰 수·첫 메시지 요지를 읽어 표로 정리하고, 금액과 평점을 함께 봐서 추천 1~2곳과 이유를 적어요. 고용하기·결제·채팅 보내기는 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
