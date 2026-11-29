/**
 * 채팅 정리: 중고나라 채팅 목록을 열어 누가 어떤 매물에 무슨 말을 했는지 정리한다(상대 닉네임·매물·마지막 말·시간·안 읽은 수). 로그인해야 한다. '책상 글에 누가 채팅했어?' 같은 질문에 쓴다. 답장은 joongna_send_chat.
 * @draft converted from v1 skills/joongna/tools.json "chats" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.item] 특정 매물 채팅만 볼 때 그 제목 일부 (예: 책상). 없으면 전체
 */
async function chats(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://web.joongna.com/chat", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "카카오로 시작|네이버로 시작|간편 로그인|로그인이 필요")) return kit.stop("중고나라 채팅을 보려면 먼저 중고나라를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("중고나라 채팅 목록 화면이에요. 대화방마다 상대 닉네임·매물 제목·마지막 메시지·시간·안 읽은 수를 짧은 표로 정리해요. '{{item}}'이 있으면 그 매물 대화만 골라 최근 메시지 몇 줄까지 읽어요. 계좌번호·전화번호·주소는 정리에 옮기지 않고 '보냈음'이라고만 적어요. 외부 메신저·선입금을 재촉하는 말이 있으면 사기 주의를 짧게 알려요. 메시지를 보내거나 대화방을 나가지 않아요. 로그인 화면이 나오면 connect_ask('joongna')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}
