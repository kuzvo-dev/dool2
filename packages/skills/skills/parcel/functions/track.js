/**
 * 택배 조회(택배사 몰라도): 택배 운송장 번호로 배송 상황을 볼 때 먼저 쓴다(택배사를 모르거나 CJ대한통운에 없다고 나왔을 때도). 번호 자릿수에 맞는 택배사만(13자리 우체국, 10~11자리 로젠, 10·12자리 CJ대한통운·한진, 12자리 롯데) 차례로 한 번에 찾아, 찾은 택배사와 처리 기록 줄(시각이 있는 줄만, 각 줄의 칸 목록: 날짜·시간·장소·상태 등)을 돌려준다. 다섯 곳 모두 없으면 그렇다고 알려 준다. 받는 분 이름은 사이트가 가린 그대로다.
 * @draft converted from v1 skills/parcel/tools.json "track" (v1 status: 검증됨(2026-11-26, 다섯 곳 모두 등록 전 번호 안내까지. 배송 중 번호는 아직)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.invoice 운송장 번호. 숫자 10~13자리 (예: 572023456781). '-'와 띄어쓰기는 빼고 넣는다
 * returns carrier: string 찾은 택배사
 * returns events: list 조회 표의 줄(위에서부터)
 */
async function track(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  if (new RegExp("^\\d{13}$").test(kit.fill("{{invoice|digits}}", s))) {
    await page.goto(kit.fill("https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1={{invoice|digits}}", s))
    screen = undefined
  }
  if (new RegExp("^\\d{13}$").test(kit.fill("{{invoice|digits}}", s))) {
    screen = await kit.waitFor(page, "배달정보를 찾지 못했습니다|처리현황")
  }
  if (new RegExp("^\\d{13}$").test(kit.fill("{{invoice|digits}}", s))) {
    screen = screen || (await read())
    // v1 extracted "tr:has(td:nth-child(4)):not(:has(td:nth-child(5)))" with CSS selectors; the page bridge reads the accessibility tree,
    // so the rows are left to the reader: the screen text is returned with the result
    s["rows_epost"] = []
    s.__screen = screen.text.slice(0, 6000)
  }
  if (kit.fill("{{#rows_epost.0}}1{{/rows_epost.0}}", s).trim() !== '') {
    s["events"] = kit.filterRows(kit.pick(s, "rows_epost"), "cells", "contains", kit.fill(":", s))
  }
  if (kit.fill("{{#events.0}}1{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    s["carrier"] = kit.find(screen, {"name":"(우체국)"})
  }
  if (new RegExp("^\\d{10,11}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    await page.goto(kit.fill("https://www.ilogen.com/web/personal/trace/{{invoice|digits}}", s))
    screen = undefined
  }
  if (new RegExp("^\\d{10,11}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = await kit.waitFor(page, "배송자료를 조회할 수 없습니다|배송상태|배송조회")
  }
  if (new RegExp("^\\d{10,11}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = screen || (await read())
    // v1 extracted "tr:has(td:nth-child(3))" with CSS selectors; the page bridge reads the accessibility tree,
    // so the rows are left to the reader: the screen text is returned with the result
    s["rows_logen"] = []
    s.__screen = screen.text.slice(0, 6000)
  }
  if (kit.fill("{{#rows_logen.0}}1{{/rows_logen.0}}", s).trim() !== '') {
    s["events"] = kit.filterRows(kit.pick(s, "rows_logen"), "cells", "contains", kit.fill(":", s))
  }
  if (kit.fill("{{#events.0}}{{^carrier.name}}1{{/carrier.name}}{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    s["carrier"] = kit.find(screen, {"name":"(로젠)"})
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    await page.goto(kit.fill("https://www.cjlogistics.com/ko/tool/parcel/tracking?gnbInvcNo={{invoice|digits}}", s))
    screen = undefined
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = await kit.waitFor(page, "운송장이 등록되지 않았거나|상품상태")
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = screen || (await read())
    // v1 extracted "#statusDetail tr:has(td:nth-child(4))" with CSS selectors; the page bridge reads the accessibility tree,
    // so the rows are left to the reader: the screen text is returned with the result
    s["rows_cj"] = []
    s.__screen = screen.text.slice(0, 6000)
  }
  if (kit.fill("{{#rows_cj.0}}1{{/rows_cj.0}}", s).trim() !== '') {
    s["events"] = kit.filterRows(kit.pick(s, "rows_cj"), "cells", "contains", kit.fill(":", s))
  }
  if (kit.fill("{{#events.0}}{{^carrier.name}}1{{/carrier.name}}{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    s["carrier"] = kit.find(screen, {"name":"(CJ대한통운)"})
  }
  if (new RegExp("^\\d{12}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    await page.goto(kit.fill("https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo={{invoice|digits}}", s))
    screen = undefined
  }
  if (new RegExp("^\\d{12}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = await kit.waitFor(page, "처리현황")
  }
  if (new RegExp("^\\d{12}$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = screen || (await read())
    // v1 extracted "tr:has(td:nth-child(3))" with CSS selectors; the page bridge reads the accessibility tree,
    // so the rows are left to the reader: the screen text is returned with the result
    s["rows_lotte"] = []
    s.__screen = screen.text.slice(0, 6000)
  }
  if (kit.fill("{{#rows_lotte.0}}1{{/rows_lotte.0}}", s).trim() !== '') {
    s["events"] = kit.filterRows(kit.pick(s, "rows_lotte"), "cells", "contains", kit.fill(":", s))
  }
  if (kit.fill("{{#events.0}}{{^carrier.name}}1{{/carrier.name}}{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    s["carrier"] = kit.find(screen, {"name":"(롯데)"})
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    await page.goto(kit.fill("https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2={{invoice|digits}}", s))
    screen = undefined
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = await kit.waitFor(page, "배송조회")
  }
  if (new RegExp("^(\\d{10}|\\d{12})$").test(kit.fill("{{^events.0}}{{invoice|digits}}{{/events.0}}", s))) {
    screen = screen || (await read())
    // v1 extracted "tr:has(td:nth-child(3))" with CSS selectors; the page bridge reads the accessibility tree,
    // so the rows are left to the reader: the screen text is returned with the result
    s["rows_hanjin"] = []
    s.__screen = screen.text.slice(0, 6000)
  }
  if (kit.fill("{{#rows_hanjin.0}}1{{/rows_hanjin.0}}", s).trim() !== '') {
    s["events"] = kit.filterRows(kit.pick(s, "rows_hanjin"), "cells", "contains", kit.fill(":", s))
  }
  if (kit.fill("{{#events.0}}{{^carrier.name}}1{{/carrier.name}}{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    s["carrier"] = kit.find(screen, {"name":"(한진)"})
  }
  if (kit.fill("{{^events.0}}1{{/events.0}}", s).trim() !== '') {
    screen = screen || (await read())
    if (kit.has(screen, "배송|조회|택배")) return kit.stop("운송장 {{invoice}}은(는) CJ대한통운·우체국·한진·롯데·로젠 어디에도 아직 등록되지 않았어요. 보낸 곳이 상품을 준비 중이거나 다른 택배사(경동·대신·일양·편의점택배 등)일 수 있어요. 메일이 연결돼 있으면 이 번호나 '운송장'으로 메일을 찾아 택배사를 확인하고, 아니면 사용자에게 택배사를 물어요.", s, {})
  }
  return { carrier: kit.value("{{carrier.name}}", s), events: kit.value("{{events}}", s), next: kit.fill("가장 최근 줄(보통 표의 마지막 줄, 우체국·롯데는 마지막, 한진·로젠은 위나 아래일 수 있음)의 상태·장소·시각을 2문장으로 알려 줘요. 계속 지켜봐 달라고 하면 goal_create로 30분 넘는 간격의 확인을 만들어요.", s), screen: s.__screen }
}
