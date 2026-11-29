/**
 * 거래 현황: 내 KREAM 구매·판매 내역(입찰 중·진행 중(검수·배송)·종료)을 연다. 로그인해야 한다. '판매한 거 검수 끝났어?', '구매 입찰 체결됐어?' 같은 질문에 쓴다.
 * @draft converted from v1 skills/kream/tools.json "trades" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.side] buying = 구매 내역, selling = 판매 내역 (기본 selling) (buying | selling)
 * @param {string} [args.item] 특정 상품만 볼 때 그 이름 일부 (예: 530). 없으면 전체
 */
async function trades(args = {}) {
  const s = kit.scope(args, {"side":"selling"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://kream.co.kr/my/{{side}}", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "이메일 주소|비밀번호 찾기|간편 로그인")) return kit.stop("KREAM 거래 내역을 보려면 먼저 KREAM을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("KREAM 내 {{side}} 내역 화면이에요(buying=구매, selling=판매). '입찰 중'·'진행 중'·'종료' 탭을 차례로 보고 상품 이름·사이즈·가격·상태(입찰 중/대기 중/발송요청/입고대기/검수 중/검수 합격/배송 중/정산 완료 등)·날짜를 짧은 표로 정리해요. '{{item}}'이 있으면 그 상품만 골라요. 입찰 취소·발송 정보 입력 같은 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('kream')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
