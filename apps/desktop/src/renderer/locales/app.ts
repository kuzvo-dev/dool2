// All user-facing chrome copy for the chat window (ADR 0029). Korean is the reference voice (docs/persona.md: warm,
// result-first, no jargon); English is complete. This is a `locales/` file, so Korean lives here and nowhere else in
// the app's code. The design mock copy (docs/design/screens/src/PC.dc.html) is matched exactly where the screen shows
// it. Demo thread/task content is seed data and lives in locales/seed.ts; lines.ts maps daemon events to `work` keys.

import type { Lang } from '@dool2/i18n'

/** The compact "일하는 중" step kinds lines.ts maps tool activity to. Never raw tool JSON — one friendly phrase each. */
export type WorkKey =
  | 'open'
  | 'read'
  | 'login'
  | 'fill'
  | 'click'
  | 'pdf'
  | 'run'
  // The engine's progress phases (ADR 0053), shown in the same in-place work line.
  | 'thinking'
  | 'checking'
  | 'continuing'
  | 'compacting'

/** The four left-nav tabs (design mock order). */
export type Tab = 'talk' | 'tasks' | 'explore' | 'me'

/** Copy for the "review new site-skill drafts" panel (learn-by-watching, ADR 0046), folded under 나의 두리. */
export interface ReviewText {
  title: string
  intro: string
  empty: string
  needsReview: string
  approve: string
  discard: string
  nudge: string
  learned: (endpoints: number, steps: number) => string
  coverage: (covered: number, total: number) => string
  clickFree: (pct: number) => string
  approved: (name: string) => string
  discarded: (name: string) => string
}

/** Copy for "what Dool2 knows" (ADR 0061), the memory list folded under 나의 두리. */
export interface MemoryText {
  title: string
  intro: string
  empty: string
  kinds: Record<'fact' | 'done' | 'pref', string>
  /** The meta line under a row: where from, as-of, when seen. */
  from: (source: string) => string
  asOf: (day: string) => string
  seen: (day: string) => string
  said: (day: string) => string
  nextCheck: (day: string) => string
  ended: string
  watching: string
  notWatching: string
  remove: string
  removed: (what: string) => string
}

/** Copy for the cards Dool2 puts to the person (ADR 0063). */
export interface AskText {
  title: (count: number) => string
  kinds: Record<'scope' | 'confirm' | 'question', string>
  allow: string
  deny: string
  go: string
  stop: string
  other: string
  fixPlaceholder: string
  send: string
  draftKinds: Record<'message' | 'email' | 'payment' | 'other', string>
  to: string
  subject: string
  amount: string
  answered: string
  closed: string
  needAll: string
}

/** The AI choice in settings. Option names are the programs' own names (Claude Code, Codex). */
export interface BrainText {
  title: string
  intro: string
  names: Record<'claude' | 'codex' | 'pi' | 'demo', string>
  /** One line under each option: what it is. */
  about: Record<'claude' | 'codex' | 'pi' | 'demo', string>
  states: Record<'ready' | 'signed-out' | 'missing' | 'needs-key', string>
  inUse: string
  use: string
  experimental: string
  keyPlaceholder: string
  keySave: string
  keyNote: string
  errors: Record<'needs-key' | 'not-ready' | 'no-keychain', string>
  switched: string
}

export interface AppText {
  /** Brand + nav. */
  brandSmall: string
  navLabel: string
  tabs: Record<Tab, string>
  nowHead: string
  /** Header. */
  doori: string
  headStatus: string
  search: string
  /** Composer. */
  placeholder: string
  voice: string
  attachAria: string
  voiceAria: string
  composerNote: string
  /** Right pane (두리의 화면). */
  screenTitle: string
  takeOver: string
  stop: string
  screenTag: string
  beforePay: string
  nextUp: string
  awaitingApproval: string
  localFoot: string
  /** Day separators + empty states. */
  dayToday: string
  dayYesterday: string
  comingSoon: string
  comingHint: string
  /** 나의 두리: autonomy level (ADR 0047). */
  meTitle: string
  levelLabel: string
  levelSub: string
  levels: Record<'ask' | 'auto' | 'full', { name: string; desc: string }>
  /** The review panel (folded under 나의 두리). */
  review: ReviewText
  /** Settings: which AI Dool2 uses (ADR 0067). */
  brain: BrainText
  /** Cards to the person (ADR 0063): scope, confirm with a draft, question with options. */
  ask: AskText
  /** What Dool2 knows (ADR 0061), folded under 나의 두리. */
  memory: MemoryText
  /** The "폰 연결" pairing screen (ADR 0047): pair a phone to approve payments/sends. */
  pair: {
    title: string
    intro: string
    codeLabel: string
    scanHint: string
    /** Scan hint for the second QR, read by the already-installed phone app (v1-compat pairing). */
    legacyScanHint: string
    waiting: string
    connected: string
    hint: string
  }
  /** Lost-phone recovery (ADR 0065): the recovery code shown once, and "forget this phone" (this PC only). */
  forget: {
    codeTitle: string
    codeBody: string
    codeKept: string
    button: string
    confirmTitle: string
    confirmBody: string
    codeLabel: string
    withOs: string
    withCode: string
    cancel: string
    done: string
    failed: (reason: string) => string
  }
  /** Approval card shown inline in the chat (phone-signed; this screen only shows what needs signing). */
  approvalTitle: string
  approvalHint: string
  /** Who the action goes to (account, phone number, e-mail, name). */
  approvalTo: (recipient: string) => string
  /** The warning when only the page named that recipient (not the person, contacts or the vault). */
  pageOnlyRecipient: string
  severalRecipients: string
  amount: (krw: number) => string
  blocked: (label: string) => string
  /** What the big stop stopped, as one line in the chat (ADR 0064). */
  stopped: (s: {
    turn: boolean
    approvals: number
    handoffs: number
    requests: number
    tasks: number
  }) => string
  /** A tab handed to the person for a CAPTCHA or an identity check (ADR 0056). */
  handoff: {
    title: string
    showHere: string
    showing: string
    done: string
    ended: string
    cancelled: string
    paneHint: string
  }
  /** The compact work-step phrases, keyed by WorkKey. */
  work: Record<WorkKey, string>
}

const KO: AppText = {
  brandSmall: '두리',
  navLabel: '주요 메뉴',
  tabs: { talk: '대화', tasks: '맡긴 일', explore: '둘러보기', me: '나의 두리' },
  nowHead: '지금',
  doori: '두리',
  headStatus: '우리 집 MacBook에서 일하는 중',
  search: '대화에서 찾기',
  placeholder: '두리에게 부탁하기 · 돈 드는 일은 먼저 물어봐요',
  voice: '말하기',
  attachAria: '첨부',
  voiceAria: '말로 부탁하기',
  composerNote: '돈 드는 일과 누군가에게 보내는 일은 꼭 먼저 물어봐요',
  screenTitle: '두리의 화면',
  takeOver: '내가 할게요',
  stop: '멈추기',
  screenTag: '두리 화면',
  beforePay: '결제 전엔 물어볼게요',
  nextUp: '다음 차례',
  awaitingApproval: '승인 대기',
  localFoot: '이 화면은 우리 집 컴퓨터에서 바로 보내요. 두리 서버엔 남지 않아요.',
  dayToday: '오늘',
  dayYesterday: '어제',
  comingSoon: '곧 들어와요',
  comingHint: '두리가 맡은 일이 생기면 여기에 모아 보여드릴게요.',
  meTitle: '나의 두리',
  levelLabel: '맡기는 정도',
  levelSub: '두리가 어디까지 스스로 해도 될지 정해요. 돈 쓰는 일은 늘 먼저 물어봐요.',
  levels: {
    ask: { name: '허락받기', desc: '일마다 먼저 물어보고 나서 해요.' },
    auto: { name: '자동', desc: '웬만한 일은 알아서 하고, 돈 드는 일만 물어봐요.' },
    full: { name: '완전 자동', desc: '정해 둔 한도 안에서 끝까지 알아서 해요. 폰 승인이 필요해요.' },
  },
  ask: {
    title: (count) => (count > 1 ? `두리가 ${count}가지 여쭤봐요` : '두리가 여쭤봐요'),
    kinds: { scope: '허락이 필요해요', confirm: '이대로 할까요?', question: '골라 주세요' },
    allow: '허락할게요',
    deny: '안 돼요',
    go: '이대로 해요',
    stop: '하지 마세요',
    other: '직접 쓸게요',
    fixPlaceholder: '고칠 점이 있으면 적어 주세요',
    send: '답하기',
    draftKinds: { message: '보낼 메시지', email: '보낼 메일', payment: '결제 내용', other: '할 일' },
    to: '받는 곳',
    subject: '제목',
    amount: '금액',
    answered: '답했어요. 두리가 이어서 할게요.',
    closed: '이 질문은 닫혔어요.',
    needAll: '모든 질문에 답해 주세요.',
  },
  memory: {
    title: '두리가 아는 것',
    intro:
      '로그인해서 본 내용, 두리가 해 둔 일, 내가 말한 바람이에요. 이 컴퓨터에만 있어요. 지우면 다시 쓰지 않아요.',
    empty: '아직 기억한 게 없어요.',
    kinds: { fact: '본 내용', done: '해 둔 일', pref: '내가 한 말' },
    from: (source) => `${source}에서`,
    asOf: (day) => `${day} 기준`,
    seen: (day) => `${day}에 봤어요`,
    said: (day) => `${day}에 말했어요`,
    nextCheck: (day) => `${day}에 다시 볼게요`,
    ended: '끝났어요',
    watching: '챙기는 중',
    notWatching: '안 챙겨요',
    remove: '지우기',
    removed: (what) => `'${what}'을(를) 지웠어요.`,
  },
  brain: {
    title: '두리가 쓰는 AI',
    intro: '이 컴퓨터에 설치된 AI 중에서 골라요. 고르면 다음 메시지부터 바로 바뀌어요.',
    names: { claude: 'Claude Code', codex: 'Codex', pi: '내 API 키', demo: '체험 모드' },
    about: {
      claude: '설치하고 로그인한 Claude Code를 그대로 써요.',
      codex: '설치하고 로그인한 Codex를 써요.',
      pi: '내 API 키로 바로 써요. 키는 이 컴퓨터의 키체인에만 보관해요.',
      demo: 'AI 없이 화면만 둘러봐요.',
    },
    states: {
      ready: '쓸 수 있어요',
      'signed-out': '설치돼 있어요. 그 프로그램에서 한 번 로그인해 주세요.',
      missing: '이 컴퓨터에 없어요',
      'needs-key': '키를 넣으면 쓸 수 있어요',
    },
    inUse: '쓰는 중',
    use: '이걸로 쓸게요',
    experimental: '실험 중',
    keyPlaceholder: 'API 키 붙여넣기',
    keySave: '저장하고 쓰기',
    keyNote: '키는 두리에게도 보여 주지 않아요.',
    errors: {
      'needs-key': 'API 키를 먼저 넣어 주세요.',
      'not-ready': '아직 쓸 수 없어요. 설치하고 로그인했는지 확인해 주세요.',
      'no-keychain': '이 컴퓨터의 키체인을 쓸 수 없어서 키를 저장하지 못했어요.',
    },
    switched: '바꿨어요. 다음 메시지부터 이 AI가 답해요.',
  },
  review: {
    title: '새 스킬 초안 검수',
    intro: '두리가 사이트를 쓰면서 배운 초안이에요. 승인하면 이 컴퓨터에서 바로 써요.',
    empty: '아직 검수할 초안이 없어요.',
    needsReview: '검수 대기',
    approve: '승인',
    discard: '버리기',
    nudge: '새 스킬 초안이 생겼어요 — 검수하기',
    learned: (endpoints, steps) =>
      endpoints > 0
        ? `바로 통로 ${endpoints}개와 화면 단계 ${steps}개를 배웠어요.`
        : `화면 단계 ${steps}개를 배웠어요.`,
    coverage: (covered, total) => `방문한 사이트 ${total}곳 중 ${covered}곳을 커버해요.`,
    clickFree: (pct) => `바로 통로 비율 ${pct}%`,
    approved: (name) => `'${name}' 초안을 승인했어요.`,
    discarded: (name) => `'${name}' 초안을 버렸어요.`,
  },
  pair: {
    title: '폰 연결',
    intro: '폰에서 결제와 보내기를 승인할 수 있어요. 폰 카메라로 QR을 찍어 연결해요.',
    codeLabel: '연결 코드',
    scanHint: '폰 카메라로 QR을 찍으면 바로 연결돼요. 안 되면 아래 코드를 넣어요.',
    legacyScanHint: '이미 설치한 두리 앱은 이 QR을 찍어 연결해요.',
    waiting: '폰 연결을 기다리고 있어요',
    connected: '폰이 연결됐어요',
    hint: '코드는 이 컴퓨터에서만 보여요. 폰은 공개 키만 보내고, 서명 키는 폰에만 남아요.',
  },
  forget: {
    codeTitle: '복구 코드',
    codeBody:
      '폰을 잃어버리면 이 코드로 이 컴퓨터에서 폰 연결을 풀 수 있어요. 종이에 적어 두세요. 다시 보여 드리지 않아요.',
    codeKept: '적어 뒀어요',
    button: '이 폰 잊기',
    confirmTitle: '연결된 폰을 잊을까요?',
    confirmBody:
      '폰을 잃어버렸을 때 써요. 잊으면 그 폰으로는 승인할 수 없고, 기다리던 승인과 하던 일도 멈춰요. 새 폰은 다시 연결하면 돼요.',
    codeLabel: '복구 코드',
    withOs: '내 컴퓨터 잠금으로 확인하고 잊기',
    withCode: '복구 코드로 잊기',
    cancel: '취소',
    done: '폰을 잊었어요. 새 폰을 연결해 주세요.',
    failed: (reason) =>
      reason === 'bad-code'
        ? '복구 코드가 맞지 않아요.'
        : reason === 'locked'
          ? '여러 번 틀려서 15분 동안 잠겼어요.'
          : reason === 'code-needed'
            ? '복구 코드를 넣어 주세요.'
            : '지금은 잊을 수 없어요.',
  },
  approvalTitle: '폰에서 승인해 주세요',
  approvalHint: '돈 쓰는 일이라 폰에서 한 번 확인이 필요해요.',
  approvalTo: (recipient: string) => `받는 곳: ${recipient}`,
  pageOnlyRecipient: '이 받는 곳은 화면에만 적혀 있었어요. 말씀하신 적 없는 곳이니 꼭 확인해 주세요.',
  severalRecipients:
    '화면에 받는 곳이 여러 개 적혀 있었어요. 말씀하신 적 없는 곳들이니 어디로 가는지 꼭 확인해 주세요.',
  amount: (krw) => `₩${krw.toLocaleString('ko-KR')}`,
  blocked: (label) => `"${label}"은(는) 지금은 할 수 없어요.`,
  stopped: (s) =>
    stoppedLine('멈췄어요: ', [
      [s.turn ? 1 : 0, () => '하던 일'],
      [s.tasks, (n) => `맡긴 일 ${n}개`],
      [s.approvals, (n) => `승인 요청 ${n}개`],
      [s.handoffs, (n) => `직접 해 달라던 화면 ${n}개`],
      [s.requests, (n) => `입력 요청 ${n}개`],
    ]) || '멈출 일이 없었어요.',
  handoff: {
    title: '직접 해 주세요',
    showHere: '이 PC에서 보기',
    showing: '오른쪽 화면에서 직접 해 주세요',
    done: '다 했어요',
    ended: '받았어요. 두리가 이어서 할게요.',
    cancelled: '멈춰서 화면을 두리에게 돌려줬어요.',
    paneHint: '화면을 눌러 직접 해 주세요. 글자는 그대로 치면 들어가요.',
  },
  work: {
    open: '페이지를 여는 중이에요',
    read: '페이지를 읽었어요',
    login: '저장해 둔 정보로 로그인했어요',
    fill: '내용을 입력했어요',
    click: '버튼을 눌렀어요',
    pdf: 'PDF로 저장했어요',
    run: '화면에서 작업하고 있어요',
    thinking: '어떻게 할지 생각하고 있어요',
    checking: '끝내기 전에 한 번 더 확인하고 있어요',
    continuing: '다시 보니 남은 게 있어서 이어서 할게요',
    compacting: '길어진 내용을 정리하고 있어요',
  },
}

const EN: AppText = {
  brandSmall: 'Dool2',
  navLabel: 'Main menu',
  tabs: { talk: 'Chat', tasks: 'Tasks', explore: 'Explore', me: 'My Dool2' },
  nowHead: 'Now',
  doori: 'Dool2',
  headStatus: 'Working on your MacBook',
  search: 'Search the chat',
  placeholder: "Ask Dool2 · I'll check first before anything that costs money",
  voice: 'Speak',
  attachAria: 'Attach',
  voiceAria: 'Ask by voice',
  composerNote: 'Dool2 always asks first before spending money or sending anything to anyone',
  screenTitle: "Dool2's screen",
  takeOver: "I'll take over",
  stop: 'Stop',
  screenTag: "Dool2's view",
  beforePay: "I'll ask before paying",
  nextUp: 'Up next',
  awaitingApproval: 'Needs approval',
  localFoot: "This screen comes straight from your computer. Nothing is kept on Dool2's servers.",
  dayToday: 'Today',
  dayYesterday: 'Yesterday',
  comingSoon: 'Coming soon',
  comingHint: "When Dool2 takes on tasks, you'll see them gathered here.",
  meTitle: 'My Dool2',
  levelLabel: 'How much to leave to Dool2',
  levelSub: 'Decide how far Dool2 may go on its own. It always asks first before spending money.',
  levels: {
    ask: { name: 'Ask first', desc: 'Checks with you before each task.' },
    auto: { name: 'Auto', desc: 'Handles the everyday things, asks only when money is involved.' },
    full: { name: 'Full auto', desc: 'Finishes on its own within a set limit. Needs phone approval.' },
  },
  ask: {
    title: (count) => (count > 1 ? `Dool2 has ${count} questions` : 'Dool2 has a question'),
    kinds: { scope: 'Permission needed', confirm: 'Go ahead like this?', question: 'Please choose' },
    allow: 'Allow',
    deny: 'Don’t allow',
    go: 'Go ahead',
    stop: 'Don’t do it',
    other: 'Write my own',
    fixPlaceholder: 'Anything to change? Write it here',
    send: 'Answer',
    draftKinds: {
      message: 'Message to send',
      email: 'Email to send',
      payment: 'Payment',
      other: 'What happens',
    },
    to: 'To',
    subject: 'Subject',
    amount: 'Amount',
    answered: 'Answered. Dool2 carries on.',
    closed: 'This question was closed.',
    needAll: 'Please answer every question.',
  },
  memory: {
    title: 'What Dool2 knows',
    intro:
      'What Dool2 saw after logging in, what it did for you, and what you told it. It stays on this computer. Delete a line and Dool2 will not use it again.',
    empty: 'Nothing remembered yet.',
    kinds: { fact: 'Seen', done: 'Done for you', pref: 'Your words' },
    from: (source) => `from ${source}`,
    asOf: (day) => `as of ${day}`,
    seen: (day) => `seen ${day}`,
    said: (day) => `you said it ${day}`,
    nextCheck: (day) => `next look ${day}`,
    ended: 'ended',
    watching: 'Looking after it',
    notWatching: 'Not looking after it',
    remove: 'Delete',
    removed: (what) => `Deleted '${what}'.`,
  },
  brain: {
    title: 'The AI Dool2 uses',
    intro: 'Pick one of the AIs on this computer. The next message uses it right away.',
    names: { claude: 'Claude Code', codex: 'Codex', pi: 'My API key', demo: 'Try-out mode' },
    about: {
      claude: 'Uses the Claude Code you installed and signed in to.',
      codex: 'Uses the Codex you installed and signed in to.',
      pi: "Uses your own API key. The key stays in this computer's keychain.",
      demo: 'Look around without an AI.',
    },
    states: {
      ready: 'Ready',
      'signed-out': 'Installed. Sign in once in that program.',
      missing: 'Not on this computer',
      'needs-key': 'Add a key to use it',
    },
    inUse: 'In use',
    use: 'Use this',
    experimental: 'Experimental',
    keyPlaceholder: 'Paste an API key',
    keySave: 'Save and use',
    keyNote: 'The key is never shown to Dool2 either.',
    errors: {
      'needs-key': 'Add an API key first.',
      'not-ready': "It isn't ready yet. Check that it's installed and signed in.",
      'no-keychain': "This computer's keychain isn't available, so the key wasn't saved.",
    },
    switched: 'Done. The next message uses this AI.',
  },
  review: {
    title: 'Review new site-skill drafts',
    intro: 'Drafts Dool2 learned while using sites. Approve one to use it on this computer right away.',
    empty: 'No drafts to review yet.',
    needsReview: 'Needs review',
    approve: 'Approve',
    discard: 'Discard',
    nudge: 'A new site-skill draft is ready — review it',
    learned: (endpoints, steps) =>
      endpoints > 0
        ? `Learned ${endpoints} click-free ${endpoints === 1 ? 'shortcut' : 'shortcuts'} and ${steps} on-screen ${steps === 1 ? 'step' : 'steps'}.`
        : `Learned ${steps} on-screen ${steps === 1 ? 'step' : 'steps'}.`,
    coverage: (covered, total) => `Covers ${covered} of ${total} sites visited.`,
    clickFree: (pct) => `Click-free ${pct}%`,
    approved: (name) => `Approved the '${name}' draft.`,
    discarded: (name) => `Discarded the '${name}' draft.`,
  },
  pair: {
    title: 'Connect your phone',
    intro: 'Approve payments and sends from your phone. Scan the QR with your phone camera to connect.',
    codeLabel: 'Connect code',
    scanHint: 'Scan the QR with your phone camera to connect. If that fails, enter the code below.',
    legacyScanHint: 'Already have the Dool2 app installed? Scan this QR to connect.',
    waiting: 'Waiting for a phone to connect',
    connected: 'A phone is connected',
    hint: 'The code only shows on this computer. The phone sends just its public key; its signing key stays on the phone.',
  },
  forget: {
    codeTitle: 'Recovery code',
    codeBody:
      "If you lose your phone, this code lets you unpair it from this computer. Write it down; it won't be shown again.",
    codeKept: "I've written it down",
    button: 'Forget this phone',
    confirmTitle: 'Forget the connected phone?',
    confirmBody:
      'Use this if you lost your phone. That phone can no longer approve anything, and waiting approvals and running work stop. Connect a new phone afterwards.',
    codeLabel: 'Recovery code',
    withOs: 'Confirm with my computer lock and forget',
    withCode: 'Forget with the recovery code',
    cancel: 'Cancel',
    done: 'The phone is forgotten. Connect your new phone.',
    failed: (reason) =>
      reason === 'bad-code'
        ? "That recovery code doesn't match."
        : reason === 'locked'
          ? 'Too many wrong tries; locked for 15 minutes.'
          : reason === 'code-needed'
            ? 'Please enter the recovery code.'
            : "The phone can't be forgotten right now.",
  },
  approvalTitle: 'Please approve on your phone',
  approvalHint: 'This spends money, so it needs one confirmation on your phone.',
  approvalTo: (recipient: string) => `To: ${recipient}`,
  pageOnlyRecipient:
    "Only the page named this recipient. You never mentioned it, so please check it's right.",
  severalRecipients:
    'The page named more than one recipient, none of them from you. Please check where this really goes.',
  amount: (krw) => `₩${krw.toLocaleString('en-US')}`,
  blocked: (label) => `"${label}" can't be done right now.`,
  stopped: (s) =>
    stoppedLine('Stopped: ', [
      [s.turn ? 1 : 0, () => 'the current work'],
      [s.tasks, (n) => `${n} background task${n === 1 ? '' : 's'}`],
      [s.approvals, (n) => `${n} approval request${n === 1 ? '' : 's'}`],
      [s.handoffs, (n) => `${n} screen${n === 1 ? '' : 's'} handed to you`],
      [s.requests, (n) => `${n} sign-in or info request${n === 1 ? '' : 's'}`],
    ]) || 'Nothing was running.',
  handoff: {
    title: 'Please do this yourself',
    showHere: 'Show on this PC',
    showing: 'Do it on the screen on the right',
    done: 'Done',
    ended: 'Got it. Dool2 is carrying on.',
    cancelled: 'Stopped, and the screen went back to Dool2.',
    paneHint: 'Click the screen to do it yourself. Just type to enter text.',
  },
  work: {
    open: 'Opening the page',
    read: 'Read the page',
    login: 'Signed in with saved details',
    fill: 'Filled in the details',
    click: 'Pressed a button',
    pdf: 'Saved as PDF',
    run: 'Working on the screen',
    thinking: 'Working out how to do it',
    checking: 'Double-checking before I finish',
    continuing: 'Something is still left, so I am carrying on',
    compacting: 'Tidying up a long conversation',
  },
}

/** "Stopped: a, b, c" from the parts that were not zero; empty when nothing was running. */
function stoppedLine(head: string, parts: [number, (n: number) => string][]): string {
  const said = parts.filter(([n]) => n > 0).map(([n, word]) => word(n))
  return said.length ? head + said.join(', ') : ''
}

const TEXT: Record<Lang, AppText> = { ko: KO, en: EN }

export function appText(lang: Lang): AppText {
  return TEXT[lang]
}
