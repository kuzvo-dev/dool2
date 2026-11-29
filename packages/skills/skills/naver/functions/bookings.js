/**
 * 네이버 예약 내역: 네이버 로그인이 필요하다. 네이버 예약(미용실·병원·식당·카페·숙소·공연 등)의 다가오는·지난 예약을 최근 것부터 읽어 날짜·가게·업종·주소·시간·몇 번째 방문과 방문 간격·담당자나 메뉴·가격을 돌려준다. '늘 가던 미용실·담당 선생님', '다니는 병원 예약 바꾸기', '지난번 그 식당', 방문 주기 챙기기에 먼저 쓴다. 가게만 보려면 keyword로 거른다. 다시 예약은 그 가게를 naver_map_places로 찾아 예약 화면으로 가거나 이 화면의 [다시 예약]을 누른다(예약 확정은 승인).
 * @draft converted from v1 skills/naver/tools.json "bookings" (v1 status: 검증됨(2026-11-20, 지난 예약 목록: 미용·카페·스튜디오·숙소, 방문 횟수·간격·담당자)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.keyword] 가게·업종으로 거르기 (예: "미용", "치과", "○○헤어"). 없으면 전부
 * @param {number} [args.limit] 몇 개까지 (기본 15)
 * returns bookings: list 예약 (최근 것부터)
 */
async function bookings(args = {}) {
  const s = kit.scope(args, {"limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://m.place.naver.com/my/timeline?tab=RESERVATION", s))
  screen = undefined
  screen = await kit.waitFor(page, "번째|예약 내역이 없|로그인 상태 유지|아이디 또는 전화번호")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "번째|예약 내역이 없|로그인 상태 유지|아이디 또는 전화번호", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "로그인 상태 유지|아이디 또는 전화번호")) return kit.stop("네이버에 로그인돼 있지 않아요.", s, { login: true })
  screen = screen || (await read())
  // v1 extracted "li:has(li.tl-map-seg)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["real"] = kit.filterRows(kit.pick(s, "all"), "place", "has", kit.fill("", s))
  s["rows"] = kit.mapRows(kit.pick(s, "real"), {"date":"date","place":"place","kind":"kind","address":"address","time":"time","visit":"visit","item":"item","price":"price","hay":"{{place}} {{kind}} {{item}}"}, 40)
  s["hit"] = kit.filterRows(kit.pick(s, "rows"), "hay", "contains", kit.fill("{{keyword}}", s))
  s["bookings"] = kit.mapRows(kit.pick(s, "hit"), {"date":"date","place":"place","kind":"kind","address":"address","time":"time","visit":"visit","item":"item","price":"price"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { bookings: kit.value("{{bookings}}", s), next: kit.fill("자주 간 가게·담당자·방문 간격을 짚어 답해요(예: '○○헤어 ○○ 원장님, 보통 5주마다'). 다시 예약은 그 가게 예약 화면에서 빈 시간을 찾아 승인받고 확정해요.", s), screen: s.__screen }
}
