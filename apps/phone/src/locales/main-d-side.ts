// Copy for separate chats, the intro, pairing and remote-screen messages in main.ts.
import { messages } from '@dool2/i18n'
import { lang } from '../lang.js'

const catalog = messages({
  ko: {
    fold: '접기',
    waitingInput: (label: string) => `넣을 것이 있어요 · ${label}`,
    open: '열기',
    send: '보내기',
    back: '뒤로',
    delete: '지우기',
    // intro
    name: '두리',
    introSub: '내 컴퓨터의 두리에게 폰으로 부탁해요.',
    step1: 'PC에서 두리 앱을 열어요',
    step2: '나의 두리 → 폰 연결에서 QR을 띄워요',
    step3Native: '아래 [QR 찍기]로 PC 화면의 QR을 찍어요',
    step3Web: '폰 카메라로 QR을 찍어요',
    scanQr: 'QR 찍기',
    encrypted: '주고받는 내용은 PC와 이 폰만 열 수 있게 암호화돼요.',
    notDoolQr: '두리 연결 QR이 아니에요. PC의 나의 두리 → 폰 연결에서 띄운 QR을 찍어 주세요',
    scanFailed: 'QR을 찍지 못했어요',
    // unsupported
    updateTitle: '업데이트가 하나 필요해요',
    updateText:
      '폰의 Android System WebView가 오래돼서 암호화를 쓸 수 없어요. Play 스토어에서 업데이트한 뒤 다시 열어 주세요.',
    updateBtn: 'Play 스토어에서 업데이트',
    browserTitle: '이 브라우저에서는 열 수 없어요',
    browserText: '아이폰은 사파리 17 이상, 안드로이드는 크롬 최신 버전에서 열어 주세요.',
    // pairing
    rejectedTitle: 'PC에서 연결을 거절했어요',
    rejectedText: 'PC에서 QR을 새로 띄워 다시 찍어 주세요.',
    connectTo: (pc: string) => `${pc}에 연결할게요`,
    pairing: '연결하는 중이에요. 연결되면 바로 대화가 열려요.',
    pairSlow:
      '아직 PC가 답하지 않아요. QR은 한 번만, 10분 동안 쓸 수 있어요. 오래됐거나 이미 썼다면 PC의 나의 두리 → 폰 연결에서 QR을 새로 띄워 주세요. 다른 폰이 이미 연결돼 있다면 그 폰에서 허락해 주세요.',
    // remote
    checkingLogin: '로그인됐는지 확인할게요',
    checkingContinue: '확인하고 이어서 할게요',
  },
  en: {
    fold: 'Show less',
    waitingInput: (label: string) => `Needs your input · ${label}`,
    open: 'Open',
    send: 'Send',
    back: 'Back',
    delete: 'Delete',
    name: 'Dool2',
    introSub: 'Ask Dool2 on your computer, from your phone.',
    step1: 'Open the Dool2 app on your PC',
    step2: 'Open My Dool2 → Connect your phone to show the QR',
    step3Native: 'Tap [Scan QR] below and scan the QR on your PC screen',
    step3Web: 'Scan the QR with your phone camera',
    scanQr: 'Scan QR',
    encrypted: 'What you send is encrypted so only your PC and this phone can open it.',
    notDoolQr: 'That isn’t a Dool2 QR. Scan the one shown in My Dool2 → Connect your phone on your PC',
    scanFailed: 'Couldn’t scan the QR',
    updateTitle: 'An update is needed',
    updateText:
      'Your phone’s Android System WebView is too old to use encryption. Update it in the Play Store, then open the app again.',
    updateBtn: 'Update in the Play Store',
    browserTitle: 'This browser can’t open Dool2',
    browserText: 'Use Safari 17 or later on iPhone, or the latest Chrome on Android.',
    rejectedTitle: 'Your PC declined the connection',
    rejectedText: 'Show a new QR on your PC and scan it again.',
    connectTo: (pc: string) => `Connecting to ${pc}`,
    pairing: 'Connecting. The chat opens as soon as it is done.',
    pairSlow:
      "Your PC hasn't answered yet. A QR works once, for 10 minutes. If it is old or was used, show a new one in My Dool2 → Connect your phone on the PC. If another phone is connected, allow this one there.",
    checkingLogin: 'Checking that you’re signed in',
    checkingContinue: 'Checking, then Dool2 will carry on',
  },
})

/** The catalog for the phone's language (read once at start). */
export const mdSide = catalog(lang)
