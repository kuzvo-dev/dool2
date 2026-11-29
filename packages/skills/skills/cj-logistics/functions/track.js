/**
 * 택배 조회: CJ대한통운 운송장인 게 확실할 때(문자·메일에 CJ대한통운이라고 적힘) 운송장 번호로 배송 상황을 조회한다. 상품 이름, 지금 상태(예: 배송출발, 배달완료)와 시각·장소, 지나온 단계 목록을 돌려준다. 받는 분·보내는 분 이름은 사이트가 가린 그대로(김*)다. 등록 전이면 그렇다고 알려 준다. 같은 번호는 30분 안에 다시 묻지 않는다. 택배사를 모르면 parcel_track을 쓴다.
 * @draft converted from v1 skills/cj-logistics/tools.json "track" (v1 status: 검증됨(2026-11-17, 등록 전 번호 안내까지. 배송 중 번호는 아직)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.invoice 운송장 번호. 숫자만 10자리나 12자리 (예: 572023456781). '-'는 빼고 넣는다
 * returns item: string 상품
 * returns status: string 지금 상태
 * returns updated: string 마지막 처리 시각
 * returns place: string 마지막 처리 장소
 * returns events: list 지나온 단계
 */
async function track(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.cjlogistics.com/ko/tool/parcel/tracking?gnbInvcNo={{invoice|digits}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "운송장이 등록되지 않았거나|상품상태")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "운송장이 등록되지 않았거나|상품상태", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "운송장이 등록되지 않았거나")) return kit.stop("운송장 {{invoice}}은(는) CJ대한통운에는 아직 등록되지 않았어요. 다른 택배사 번호일 수 있으니 같은 번호로 parcel_track을 바로 불러 롯데·로젠·우체국·한진까지 찾아요(사용자에게 묻기 전에).", s, {})
  screen = screen || (await read())
  // v1 extracted "tbody:has(#itemNm) tr" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["info"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted "#statusDetail tr:has(td:nth-child(4))" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["events"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { item: kit.value("{{info.0.item}}", s), status: kit.value("{{events.-1.step}} — {{events.-1.status}}", s), updated: kit.value("{{events.-1.time}}", s), place: kit.value("{{events.-1.place}}", s), events: kit.value("{{events}}", s), next: kit.fill("배달 전이면 사용자에게 지금 상태와 마지막 장소를 짧게 알려 줘요. 계속 지켜봐 달라고 하면 goal_create로 30분 넘는 간격의 확인을 만들어요.", s), screen: s.__screen }
}
