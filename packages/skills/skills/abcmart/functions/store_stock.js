/**
 * 매장 재고 보기: 로그인 없이 된다. ABC마트·그랜드스테이지 상품 화면의 '매장별 재고확인'을 열어 그 사이즈가 있는 오프라인 매장을 돌려준다: 매장 이름·주소·재고 수·영업시간과 상품 색상·스타일 코드. 재고 있는 매장만 많은 순으로 9곳까지. '근처 매장에 ○○ 260 있어?'에 쓴다. 근처를 보려면 region(시·도)을 사용자 위치로 채우고, 더 좁히려면 매장 이름 낱말(store, 예: 강남·홍대·명동·스타필드·타임스퀘어)을 함께 준다(구 이름은 매장 이름에 없다). 비우면 전국에서 재고 많은 매장. product_no는 abcmart_search에서. 매장 재고는 실시간으로 바뀌니 가기 전에 매장에 확인하라고 함께 말한다.
 * @draft converted from v1 skills/abcmart/tools.json "store_stock" (v1 status: 검증됨(2026-11-21, 에어 포스 1 07 화이트 260·265 전국 매장 재고·색상, 서울·매장 이름 좁히기는 매장 재고 창에서 확인)); not yet run in v2.
 * Partial: chooses from a dropdown; reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.product_no abcmart_search가 준 상품 번호 (예: 1020081722)
 * @param {string} args.size 사이즈, 화면 표기 그대로 (예: 260, 235, 2XL)
 * @param {string} [args.region] 시·도 (예: 서울, 경기, 부산, 제주). 비우면 전국. 구·동으로는 못 좁히니 store로 좁힌다
 * @param {string} [args.store] 매장 이름에 든 낱말 (예: 강남, 홍대, 명동, 스타필드). 주소가 아니라 매장 이름으로 찾는다
 * returns product: string 상품 이름
 * returns color: string 색상 (예: WHITE)
 * returns style: string 스타일-색상 코드 (예: CW2288-111)
 * returns size: string
 * returns total: integer 조건에 맞는, 재고 있는 매장 수
 * returns stores: list 재고 있는 매장 (재고 많은 순, 9곳까지)
 * returns link: string 상품 화면
 */
async function store_stock(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://grandstage.a-rt.com/product?prdtNo={{product_no}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "매장별 재고확인")
  if (!screen.found) return kit.stop("이 상품 화면에 매장 재고 확인이 없어요. 판매가 끝났거나 매장에서 팔지 않는 상품일 수 있어요. abcmart_search로 다시 찾아볼게요.", s)
  screen = screen || (await read())
  s["info"] = kit.find(screen, {"product":"\\n([^\\n]+)\\n[A-Za-z0-9][^\\n]*\\n상품코드","style":"스타일코드 : (\\S+)","color_code":"색상코드 : (\\S+)","color":"\\n소재 [^\\n]*?색상 ([^\\n]+)"})
  try {
    await kit.clickText(page, kit.fill("{{size}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  if (!(await kit.clickText(page, kit.fill("매장별 재고확인", s)))) return kit.stop("Could not find 매장별 재고확인 on the page", s)
  screen = undefined
  screen = await kit.waitFor(page, "개의 매장이 있습니다|옵션\\(사이즈\\)을 선택해주세요|재고가 없습니다")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개의 매장이 있습니다|옵션\\(사이즈\\)을 선택해주세요|재고가 없습니다", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  s["dlg"] = kit.find(screen, {"unpicked":"(옵션\\(사이즈\\)을 선택해주세요)"})
  if (kit.fill("{{dlg.unpicked}}", s).trim() !== '') {
    try {
      // v1 chose "{{size}}" in the dropdown "^선택$"; do it from the snapshot if needed
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{dlg.unpicked}}", s).trim() !== '') {
    // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  }
  screen = screen || (await read())
  if (kit.has(screen, "옵션\\(사이즈\\)을 선택해주세요")) return kit.stop("이 상품에는 {{size}} 사이즈가 없어요. abcmart_search의 sizes·sold_out_sizes에서 있는 사이즈를 골라 다시 불러요.", s, {})
  if (kit.fill("{{region}}", s).trim() !== '') {
    // v1 chose "{{region}}" in the dropdown "^전국$"; do it from the snapshot if needed
  }
  if (kit.fill("{{store}}", s).trim() !== '') {
    await kit.typeInto(page, "검색어를 입력해 주세요", kit.fill("{{store}}", s))
    screen = undefined
  }
  if (kit.fill("{{region}}{{store}}", s).trim() !== '') {
    if (!(await kit.clickText(page, kit.fill("검색", s)))) return kit.stop("Could not find 검색 on the page", s)
    screen = undefined
  }
  if (kit.fill("{{region}}{{store}}", s).trim() !== '') {
    // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  }
  screen = screen || (await read())
  if (kit.has(screen, "해당 상품의 재고가 없습니다")) return kit.stop("{{region}} {{store}} 조건에는 {{size}} 재고가 있는 매장이 없어요. 범위를 넓혀(store를 빼고 region만, 또는 전국) 다시 볼게요.", s, {})
  // v1 read the response the page itself loads from //product/stock/get-store-stock-list/ (pick page); see data.json
  s["res"] = s["res"] || undefined
  s["stores"] = kit.mapRows(kit.pick(s, "res.content"), {"store":"storeName","address":"{{postAddrText}} {{dtlAddrText}}","stock":"currQty","hours":"{{businessOperDayStr}} {{businessStartTime}}~{{businessEndTime}}","hours_more":"{{#businessOperDaySecondStr}}{{businessOperDaySecondStr}} {{businessStartTimeSecond}}~{{businessEndTimeSecond}}{{/businessOperDaySecondStr}}","phone":"telNoText"}, 9)
  return { product: kit.value("{{info.product}}", s), color: kit.value("{{info.color}}", s), style: kit.value("{{info.style}}{{#info.color_code}}-{{info.color_code}}{{/info.color_code}}", s), size: kit.value("{{size}}", s), total: kit.value("{{res.totalCount}}", s), stores: kit.value("{{stores}}", s), link: kit.value("https://grandstage.a-rt.com/product?prdtNo={{product_no}}", s), next: kit.fill("색상(color)이 사용자가 말한 색과 맞는지 먼저 봐요(다르면 abcmart_search에서 다른 상품을 골라 다시). 사용자 위치에서 가까운 매장 2~3곳을 주소·영업시간과 함께 짧게 알려 주고, 재고는 실시간으로 바뀌니 가기 전에 매장에 확인하면 좋다고 한 줄 붙여요. 근처에 없으면 범위를 넓혀 한 번 더 봐요.", s) }
}
