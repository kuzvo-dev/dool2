/**
 * 열차 자리 찾기: 로그인 없이 된다. 코레일 승차권 조회 화면에서 출발역→도착역, 그 날 그 시각 뒤로 열차 10편쯤의 출발·도착 시각, 열차 종류·번호, 일반실·특실 자리(예약가능·매진임박·좌석부족·매진), 입석·자유석, 어른 1명 요금을 돌려준다. KTX·SRT(수서 출발)·ITX·무궁화 자리·시간표·요금을 물으면 먼저 쓴다. '매진이면 취소표 나오면 알려 줘'는 지금 한 번 보고, 매진이면 goal_create(every·notify when_found·until 출발 날짜)로 이 도구를 available_only=true로 다시 부르게 한다. 예약대기·예매는 연결(로그인)한 뒤 사이트에서.
 * @draft converted from v1 skills/korail/tools.json "trains" (v1 status: 검증됨(2026-11-19, 서울→부산 금요일 저녁·서울→대전, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발역 이름만, '역'은 빼고 코레일 표기로 (예: 서울, 용산, 수서, 광명, 대전, 동대구, 부산). '서울역'→서울, '부산역'→부산
 * @param {string} args.to 도착역 이름만, '역'은 빼고 (예: 부산, 대전, 오송, 천안아산, 광주송정, 강릉)
 * @param {string} [args.date] 타는 날 YYYY-MM-DD (예: 2026-11-20). '금요일'처럼 말하면 날짜로 바꿔 넣어요. 비우면 오늘
 * @param {string} [args.time] 이 시각 뒤로 출발하는 열차부터 HH:MM (예: 저녁 18:00, 아침 07:00)
 * @param {string} [args.until] (선택) 이 시각까지 출발하는 열차만 HH:MM (예: '저녁 6~8시'면 time 18:00, until 20:00)
 * @param {boolean} [args.ktx_only] true면 KTX(KTX-산천·이음 포함)만
 * @param {boolean} [args.nearby] true면 가까운 역 열차도 함께 (서울을 고르면 수서·용산·청량리 출발도). SRT·수서를 말하거나 서울 쪽이 매진일 때
 * @param {boolean} [args.available_only] true면 일반실이나 특실을 지금 예매할 수 있는 열차만 (취소표 지켜보기에 써요)
 * returns trains: list 열차 (출발 시각 순)
 * returns more: string Y면 마지막 열차 뒤로 더 있어요 (time을 마지막 출발 시각 뒤로 다시 불러요)
 * returns link: string 코레일에서 이 조회를 여는 주소 (사용자가 예매·예약대기할 때)
 */
async function trains(args = {}) {
  const s = kit.scope(args, {"time":"06:00","ktx_only":false,"nearby":false,"available_only":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.korail.com/ticket/search/list?txtGoStart={{from|url}}&txtGoEnd={{to|url}}&txtGoAbrdDt={{#date}}{{date|digits}}{{/date}}{{^date}}{{today|digits}}{{/date}}&txtGoHour={{time|digits}}00&txtPsgFlg_1=1&txtTrnGpCd={{#ktx_only}}100{{/ktx_only}}{{^ktx_only}}109{{/ktx_only}}{{#nearby}}&adjStnScdlOfrFlg=Y&adjStnScdlOfrFlg2=Y&srtCheckYn=Y&ebizCrossCheck=Y{{/nearby}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "소요시간|안내 메시지|운행하는 열차가 없|접속\\s*대기|미허가 도구")
  screen = screen || (await read())
  if (kit.has(screen, "미허가 도구|비정상적인 접근|Access Denied")) return kit.stop("코레일이 이 브라우저의 조회를 막았어요(매크로 의심 안내). 같은 구간은 SRT(srt 도구)나 웹 검색으로 이어서 찾아볼게요.", s, { blocked: true })
  screen = screen || (await read())
  if (kit.has(screen, "입력값오류")) return kit.stop("코레일이 역 이름을 못 알아들었어요({{from}}→{{to}}). '역'을 빼고 코레일 표기로 다시 불러요 (예: 서울, 용산, 수서, 동대구, 천안아산, 광주송정).", s, {})
  screen = screen || (await read())
  if (kit.has(screen, "예약발매 준비 중|예약가능한 시간이 아닙니다")) return kit.stop("{{#date}}{{date}}{{/date}}{{^date}}오늘{{/date}} 승차권은 아직 팔기 전이에요. 코레일은 보통 출발 한 달 전부터 팔아요. 열리는 날을 알려 드릴까요?", s, {})
  screen = screen || (await read())
  if (kit.has(screen, "접속\\s*대기")) return kit.stop("지금 코레일 접속자가 많아 대기 순번이 걸렸어요. 몇 분 뒤에 다시 볼게요.", s, {})
  screen = screen || (await read())
  if (kit.has(screen, "운행하는 열차가 없")) return kit.stop("{{#date}}{{date}}{{/date}}{{^date}}오늘{{/date}} {{time}} 뒤로 {{from}}→{{to}} 열차가 없어요. 시각을 앞당기거나 다음 날로, 또는 nearby=true로 가까운 역까지 넓혀 볼 수 있어요.", s, {})
  // v1 read the response the page itself loads from /korail\.com/web_s//; see data.json
  s["raw"] = s["raw"] || undefined
  s["all"] = kit.mapRows(kit.pick(s, "raw.trn_infos.trn_info"), {"train":"{{h_trn_clsf_nm}} {{h_trn_no}}","from":"h_dpt_rs_stn_nm","to":"h_arv_rs_stn_nm","depart":"h_dpt_tm_qb","arrive":"h_arv_tm_qb","general":"h_gen_rsv_nm","special":"h_spe_rsv_nm","standing":"h_stnd_rsv_nm","free_seat":"h_free_rsv_nm","price":"h_rsv_psb_nm","price_special":"h_spe_rsv_psb_nm","codes":"/{{h_gen_rsv_cd}}/{{h_spe_rsv_cd}}/"}, 20)
  s["open"] = kit.filterRows(kit.pick(s, "all"), "codes", "contains", kit.fill("{{#available_only}}/11/{{/available_only}}", s))
  s["trains"] = kit.filterRows(kit.pick(s, "open"), "depart", "lte", kit.fill("{{until}}", s))
  return { trains: kit.value("{{trains}}", s), more: kit.value("{{raw.h_next_pg_flg}}", s), link: kit.value("https://www.korail.com/ticket/search/list?txtGoStart={{from|url}}&txtGoEnd={{to|url}}&txtGoAbrdDt={{#date}}{{date|digits}}{{/date}}{{^date}}{{today|digits}}{{/date}}&txtGoHour={{time|digits}}00&txtPsgFlg_1=1&txtTrnGpCd={{#ktx_only}}100{{/ktx_only}}{{^ktx_only}}109{{/ktx_only}}{{#nearby}}&adjStnScdlOfrFlg=Y&adjStnScdlOfrFlg2=Y&srtCheckYn=Y&ebizCrossCheck=Y{{/nearby}}", s), next: kit.fill("show_list로 열차마다 한 줄(출발→도착 시각·열차, value 요금, state 일반실 상태, 매진은 tone stop)을 붙이고, 글은 결론 한 줄(자리 있는 가장 이른 열차·요금)만. 다 매진이면 취소표 지켜보기(goal_create, available_only=true로 이 도구)를 권해요. 지켜보다 자리가 나오면 열차·시각·요금과 link를 알려요. 자리는 금방 다시 팔릴 수 있으니, 열차를 고르면 두리가 바로 예매를 준비한다고(결제 전에 승인 카드) 제안하고 고를 열차를 quick replies로 붙여요. 사이트에서 직접 하라고 하지 않아요.", s) }
}
