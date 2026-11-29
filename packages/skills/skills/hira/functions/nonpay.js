/**
 * 병원 비급여 진료비 비교: 로그인 없이 된다. 건강보험심사평가원 '비급여 진료비용 정보'에서 한 지역(시·도, 시·군·구) 병원들이 신고한 비급여 가격을 병원별로 돌려준다: 병원 이름·종류·도로명 주소·전화·항목 이름·최저~최고 가격·특이사항·신고 기준월·적용 시작일. 사이트 검색 결과 첫 쪽(10곳 안팎)이라 싼 순이 아니니 값을 견줘 골라 말한다. '○○ 근처 도수치료·MRI·초음파 가격 비교', '체외충격파 싼 데'에 쓴다. 사용자에게 병원마다 전화해 보라고 하지 말고 이걸로 먼저 찾는다. 동(洞)으로는 못 고르니 시·군·구로 찾고, 동네는 near(병원·역 이름이나 도로명 낱말, 예: 정자)로 좁히거나 결과 주소를 보고 고른다. 도수치료는 2026-07-01부터 관리급여로 바뀌었지만 병원 신고 가격은 그대로 나온다.
 * @draft converted from v1 skills/hira/tools.json "nonpay" (v1 status: 검증됨(2026-11-22, MRI 강남구 무릎→슬관절로 찾아 6곳, 도수치료 분당구 72건 중 첫 쪽 10곳)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.item 항목 이름 낱말 (예: 도수치료, 체외충격파, MRI, 초음파, 대상포진, 임플란트, 영양주사). 사이트가 항목 이름·병원 이름에 이 글이 그대로 든 것을 찾으니 낱말 하나로 (예: 'MRI 무릎' 말고 'MRI')
 * @param {string} args.sido 시·도 (광주·전남은 '전남광주') (서울 | 부산 | 대구 | 인천 | 전남광주 | 대전 | 울산 | 세종 | 경기 | 강원 | 충북 | 충남 | 전북 | 경북 | 경남 | 제주)
 * @param {string} [args.sggu] 시·군·구, 사이트 표기대로 (예: 성남시 분당구, 강남구, 수원시 영통구, 화성시 동탄구). 비우면 시·도 전체
 * @param {string} [args.detail] 부위·종류 낱말 하나 (예: MRI면 무릎·어깨·척추·뇌, 초음파면 갑상선·유방). 주면 사이트에서 이 낱말로 찾고 그중 item 항목만 보여 준다. 사이트는 의학 용어로 적으니 무릎·어깨·손목은 슬관절·견관절·수관절로 바꿔 찾고, 그 밖은 사이트 표기로 (팔꿈치=주관절, 엉덩이 관절=고관절, 목=경추, 허리=요추). 비우면 전부
 * @param {string} [args.near] 병원 이름이나 도로명 주소에 든 말로 좁히기 (예: 정자, 정형외과, 불정로). 동 이름은 주소에 없으니 병원 이름·역 이름 낱말로. 비우면 전부
 * returns searched: string 찾아본 지역과 항목, 전체 병원 수
 * returns prices: list 병원별 가격 (사이트 검색 결과 첫 쪽)
 * returns link: string 심평원 비급여 진료비 화면
 */
async function nonpay(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.hira.or.kr/npay/index.do?pgmid=HIRAA030009000000", s))
  screen = undefined
  screen = await kit.waitFor(page, "비급여 진료비 항목")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "비급여 진료비 항목", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await kit.waitFor(page, "공개자료 활용 유의사항")
  try {
    await kit.clickText(page, kit.fill("위의 사항을 확인하였습니다", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  try {
    await kit.clickText(page, kit.fill("닫기", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1000 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("시/도 선택, 시/도 선택", s)))) return kit.stop("Could not find 시/도 선택, 시/도 선택 on the page", s)
  screen = undefined
  if (!(await kit.clickText(page, kit.fill("{{sido}}", s)))) return kit.stop("Could not find {{sido}} on the page", s)
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  if (kit.fill("{{sggu}}", s).trim() !== '') {
    if (!(await kit.clickText(page, kit.fill("시/군/구 선택, 전체", s)))) return kit.stop("Could not find 시/군/구 선택, 전체 on the page", s)
    screen = undefined
  }
  if (kit.fill("{{sggu}}", s).trim() !== '') {
    // v1 slept 600 ms here; the sandbox has no timers, the next read polls instead
  }
  if (kit.fill("{{sggu}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("{{sggu}}", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{sggu}}", s).trim() !== '') {
    screen = screen || (await read())
    s["g1"] = kit.find(screen, {"got":"{{sggu|re}}"})
  }
  if (kit.fill("{{#sggu}}{{^g1.got}}1{{/g1.got}}{{/sggu}}", s).trim() !== '') {
    await page.press("PageDown")
    screen = undefined
  }
  if (kit.fill("{{#sggu}}{{^g1.got}}1{{/g1.got}}{{/sggu}}", s).trim() !== '') {
    await page.press("PageDown")
    screen = undefined
  }
  if (kit.fill("{{#sggu}}{{^g1.got}}1{{/g1.got}}{{/sggu}}", s).trim() !== '') {
    // v1 slept 400 ms here; the sandbox has no timers, the next read polls instead
  }
  if (kit.fill("{{#sggu}}{{^g1.got}}1{{/g1.got}}{{/sggu}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("{{sggu}}", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{#sggu}}{{^g1.got}}1{{/g1.got}}{{/sggu}}", s).trim() !== '') {
    screen = screen || (await read())
    s["g2"] = kit.find(screen, {"got":"{{sggu|re}}"})
  }
  if (kit.fill("{{#sggu}}{{^g2.got}}1{{/g2.got}}{{/sggu}}", s).trim() !== '') {
    await page.press("PageDown")
    screen = undefined
  }
  if (kit.fill("{{#sggu}}{{^g2.got}}1{{/g2.got}}{{/sggu}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("{{sggu}}", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{#sggu}}{{^g2.got}}1{{/g2.got}}{{/sggu}}", s).trim() !== '') {
    screen = screen || (await read())
    s["g3"] = kit.find(screen, {"got":"{{sggu|re}}"})
  }
  if (kit.fill("{{#sggu}}{{^g3.got}}1{{/g3.got}}{{/sggu}}", s).trim() !== '') {
    await page.press("PageDown")
    screen = undefined
  }
  if (kit.fill("{{#sggu}}{{^g3.got}}1{{/g3.got}}{{/sggu}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("{{sggu}}", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{#sggu}}{{^g3.got}}1{{/g3.got}}{{/sggu}}", s).trim() !== '') {
    screen = screen || (await read())
    s["g4"] = kit.find(screen, {"got":"{{sggu|re}}"})
  }
  if (kit.fill("{{sggu}}", s).trim() !== '') {
    screen = await kit.waitFor(page, "{{sggu|re}}")
    if (!screen.found) return kit.stop("심평원 지역 목록에서 '{{sggu}}'을(를) 찾지 못했어요. 시·군·구를 사이트 표기(예: 성남시 분당구, 강남구, 수원시 영통구)로 다시 찾아볼게요.", s)
  }
  if (!(await kit.clickText(page, kit.fill("비급여 진료비용 상세 검색", s)))) return kit.stop("Could not find 비급여 진료비용 상세 검색 on the page", s)
  screen = undefined
  await kit.typeInto(page, "결과 내 재검색", kit.fill("{{item}}", s))
  await page.press('Enter')
  screen = undefined
  // v1 read the response the page itself loads from /selectNpayDamtPubList\.do/ (pick dsNpayDamtPubList); see data.json
  s["list"] = s["list"] || undefined
  if (kit.fill("{{detail}}", s).trim() !== '') {
    s["ask"] = kit.mapRows(kit.pick(s, "list"), {"d":"{{detail}}"}, 1)
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    s["knee"] = kit.filterRows(kit.pick(s, "ask"), "d", "contains", kit.fill("무릎", s))
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    s["shoulder"] = kit.filterRows(kit.pick(s, "ask"), "d", "contains", kit.fill("어깨", s))
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    s["wrist"] = kit.filterRows(kit.pick(s, "ask"), "d", "contains", kit.fill("손목", s))
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    await kit.typeInto(page, "결과 내 재검색", kit.fill("{{#knee.0}}슬관절{{/knee.0}}{{#shoulder.0}}견관절{{/shoulder.0}}{{#wrist.0}}수관절{{/wrist.0}}{{^knee.0}}{{^shoulder.0}}{{^wrist.0}}{{detail}}{{/wrist.0}}{{/shoulder.0}}{{/knee.0}}", s))
    await page.press('Enter')
    screen = undefined
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  }
  if (kit.fill("{{detail}}", s).trim() !== '') {
    // v1 read the response the page itself loads from /selectNpayDamtPubList\.do/ (pick dsNpayDamtPubList); see data.json
    s["list"] = s["list"] || undefined
  }
  screen = screen || (await read())
  s["count"] = kit.find(screen, {"total":"검색결과 총([0-9,]+)건"})
  screen = screen || (await read())
  if (kit.has(screen, "검색결과 총0건")) return kit.stop("심평원에 {{sido}}{{#sggu}} {{sggu}}{{/sggu}} '{{item}}'{{#detail}} '{{detail}}'{{/detail}} 가격을 신고한 병원이 없어요. 낱말을 줄이거나(예: 'MRI 무릎' 대신 'MRI') 옆 시·군·구로 다시 찾아볼게요.", s, {})
  s["part"] = kit.filterRows(kit.pick(s, "list"), "npayCdNm", "contains", kit.fill("{{#detail}}{{item}}{{/detail}}", s))
  s["rows"] = kit.mapRows(kit.pick(s, "part"), {"hospital":"yadmNm","kind":"clCdNm","address":"addr","phone":"yadmGdTelnoTxt","item":"npayCdNm","min_price":"minPrc","max_price":"maxPrc","note":"rmkTxt","updated":"pubYm","since":"adtFrDd","where":"{{yadmNm}} {{addr}}"}, 40)
  s["prices"] = kit.filterRows(kit.pick(s, "rows"), "where", "contains", kit.fill("{{near}}", s))
  return { searched: kit.value("{{sido}}{{#sggu}} {{sggu}}{{/sggu}} '{{item}}'{{#detail}} '{{detail}}'{{/detail}} 검색 결과 {{count.total}}건{{#detail}}(이 부위 모든 항목 수, 그중 '{{item}}'만 보여 줌){{/detail}}", s), prices: kit.value("{{prices}}", s), link: kit.value("https://www.hira.or.kr/npay/index.do?pgmid=HIRAA030009000000", s), next: kit.fill("찾아본 지역·병원 수(searched)를 먼저 말하고, 싼 곳 3~5곳을 병원 이름·가격·주소로 보여 줘요. 사용자가 말한 동네(동·역)가 있으면 주소·병원 이름으로 가까운 곳을 골라 먼저 말해요. 같은 항목도 시간·횟수·부위에 따라 값이 다르니 item·note가 다르면 함께 말해요. 병원에 전화해 보라고 권하지 않아요.", s) }
}
