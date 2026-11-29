/**
 * 습득물 보관 상태 보기: 로그인 없이 된다. lost112_search로 찾은 습득물 하나의 자세한 정보를 돌려준다: 유실물 상태(보관중·반환 등)·습득 일시·상세 설명(색·특이사항)·접수 장소·보관 장소·보관 장소 연락처. '그 우산 지금 어디 있어, 어떻게 찾아?'에 쓴다. 찾으러 갈 때는 신분증을 챙기라고 함께 말한다.
 * @draft converted from v1 skills/lost112/tools.json "detail" (v1 status: 검증됨(2026-11-21, 석남역 장우산 보관중·연락처, 없는 관리번호 안내)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.id 관리번호 (lost112_search 결과의 id, 예: V0001942L11210004)
 * @param {string} [args.sn] 순번 (lost112_search 결과의 sn, 보통 1)
 * returns name: string
 * returns status: string 유실물 상태 (보관중·반환완료 등)
 * returns found_at: string 습득 일시 (예: 2026-11-21, 03시 경)
 * returns found_place: string 습득 장소 종류 (지하철·노상 등)
 * returns detail: string 상세 내용 (색·특이사항·찾는 방법)
 * returns received_at: string 접수 장소
 * returns storage: string 보관 장소
 * returns phone: string 보관 장소 연락처
 * returns link: string
 */
async function detail(args = {}) {
  const s = kit.scope(args, {"sn":"1"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://minwon24.police.go.kr/cvlcpt/selectFindListDetail.do?cvlcptId=MW-201&pkupCmdtyMngId={{id}}&sortSn={{sn}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "유실물 상태|찾을 수 없|존재하지 않")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "유실물 상태|찾을 수 없|존재하지 않", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await kit.waitFor(page, "유실물 상태")
  if (!screen.found) return kit.stop("그 관리번호({{id}})의 습득물 정보가 지금은 없어요. 이미 주인에게 돌려줬거나 기간이 지나 정리됐을 수 있어요. lost112_search로 다시 찾아볼게요.", s)
  screen = screen || (await read())
  s["d"] = kit.find(screen, {"name":"([^\\n]+)\\n+습득 정보","status":"유실물 상태\\s*([^\\n]+)","found_at":"습득 정보\\s*습득일\\s*([^\\n]+)","found_place":"습득 장소\\s*([^\\n]+)","detail":"상세내용\\s*([\\s\\S]{0,190}?)\\n*※","received_at":"접수장소\\s*([^\\n]+)","storage":"관리번호[^\\n]*\\n+보관장소\\s*([^\\n]+)","phone":"보관장소 연락처\\s*([0-9-]{7,})"})
  return { name: kit.value("{{d.name}}", s), status: kit.value("{{d.status}}", s), found_at: kit.value("{{d.found_at}}", s), found_place: kit.value("{{d.found_place}}", s), detail: kit.value("{{d.detail}}", s), received_at: kit.value("{{d.received_at}}", s), storage: kit.value("{{d.storage}}", s), phone: kit.value("{{d.phone}}", s), link: kit.value("https://minwon24.police.go.kr/cvlcpt/selectFindListDetail.do?cvlcptId=MW-201&pkupCmdtyMngId={{id}}&sortSn={{sn}}", s), next: kit.fill("보관 상태와 보관 장소·연락처를 말하고, 찾으러 갈 때 신분증을 챙기라고 알려 줘요. 지하철 역 보관물은 1주일쯤 지나면 경찰서로 넘어가니 그 전에 가는 게 좋다고 말해요.", s) }
}
