/**
 * 체험단 찾기: 로그인한 사용자가 검색어(지역·가게·제품, 예: 망원 카페, 홍대 맛집)로 레뷰 체험단을 찾는다. 레뷰는 검색 결과를 로그인해야 보여 준다. 열린 결과에서 캠페인 이름·제공 내역·남은 기간·신청/모집 인원·캠페인 번호를 정리한다. 신청은 revu_apply.
 * @draft converted from v1 skills/revu/tools.json "search" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 검색어 (예: 망원 카페, 홍대 맛집, 선크림)
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.revu.net/search?keyword={{keyword|url}}", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "SNS 계정으로 시작하기|신청")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "SNS 계정으로 시작하기")) return kit.stop("레뷰는 로그인해야 검색 결과를 보여 줘요. 연결하면 바로 찾아 드릴게요. 지금은 revu_trending으로 인기 체험단만 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("레뷰 '{{keyword}}' 검색 결과예요. 신청 가능한 캠페인부터 이름·제공 내역·남은 기간·신청/모집 인원·주소의 캠페인 번호(/campaign/숫자)를 읽어 최대 10개 정리해요. 신청 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
