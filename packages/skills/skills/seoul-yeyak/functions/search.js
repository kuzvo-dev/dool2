/**
 * 빈 시설 찾기: 로그인 없이 된다. 서울시 공공서비스예약에서 시설 종류(테니스장·풋살장·캠핑장 등)와 검색어(장소·구 이름)로 예약 서비스를 찾는다. 줄마다 서비스 이름·상태(접수중·마감 등)·유료/무료·선착순/추첨·장소·이용 대상·접수 기간·이용 기간을 돌려준다. 날짜·시간별 빈 자리는 seoul-yeyak_prepare_booking이 상세 화면을 열어 확인한다(상세 주소를 바로 열면 사이트가 비정상 접근으로 막는다).
 * @draft converted from v1 skills/seoul-yeyak/tools.json "search" (v1 status: 검증됨(2026-11-17, 테니스장·풋살장 검색과 구 이름 검색)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.group] 분류: T100 체육시설(축구·풋살·테니스·수영 등 T1xx), T500 공간시설(캠핑장·회의실·강당 등 T5xx) (T100 | T500)
 * @param {string} args.kind T107축구 T109풋살 T106족구 T105야구 T108테니스 T101농구 T103배구 T102다목적 T125운동장 T126체육관 T104배드민턴 T127탁구 T117수영 T115파크골프 T118피클볼 T502캠핑 T506다목적실 T505강의실 T509회의실 T504강당 T508공유공간 T511공연장 T507전시실 T513광장 (T107 | T109 | T106 | T105 | T108 | T101 | T103 | T102 | T125 | T126 | T104 | T127 | T117 | T115 | T118 | T502 | T506 | T505 | T509 | T504 | T508 | T511 | T507 | T513)
 * @param {string} [args.keyword] 장소·구·서비스 이름 일부 (예: 서초, 월드컵, 잠실). 비우면 그 종류 전체
 * @param {number} [args.limit] 몇 개까지 (기본 12)
 * returns total: string 검색된 서비스 수 (총 N 건)
 * returns services: list 예약 서비스
 */
async function search(args = {}) {
  const s = kit.scope(args, {"group":"T100","keyword":"","limit":12})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://yeyak.seoul.go.kr/web/search/selectPageListDetailSearchImg.do?code={{group|url}}&dCode={{kind|url}}&sch_text={{keyword|url}}", s))
  screen = undefined
  screen = screen || (await read())
  if (kit.has(screen, "비정상 접근이 감지되어")) return kit.stop("서울시 공공서비스예약이 지금 이 브라우저의 접속을 막았어요(비정상 접근 차단). 바로 다시 열면 더 오래 막혀요. 같은 시설은 구청·시설 누리집 예약 화면에서 이어서 찾아볼게요.", s, { blocked: true })
  screen = await kit.waitFor(page, "총 [\\d,]+ 건")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "총 [\\d,]+ 건", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  s["count"] = kit.find(screen, {"total":"총 ([\\d,]+) 건"})
  screen = screen || (await read())
  // v1 extracted "li:has(> a[onclick*='fnDetailPage'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["services"] = kit.mapRows(kit.pick(s, "found"), {"title":"title","image":"image","status":"status","fee":"fee","method":"method","place":"place","target":"target","apply_period":"apply_period","use_period":"use_period","link":"{{#svc_id}}https://yeyak.seoul.go.kr/web/reservation/selectReservView.do?rsv_svc_id={{svc_id}}{{/svc_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { total: kit.value("{{count.total}}", s), services: kit.value("{{services}}", s), next: kit.fill("접수중이고 이용 기간이 사용자가 원한 날짜에 걸치는 것 2~4개를 장소·이름·유료 여부로 보여 줘요. 날짜·시간별 빈 자리는 seoul-yeyak_prepare_booking에 그 서비스 이름(title)을 넘겨 상세 화면에서 확인해요.", s), screen: s.__screen }
}
