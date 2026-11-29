// Copy for the pay-method sheet, the + menu, the message sheet, the Dool2 panel and the approval sheet (main.ts).
import { messages } from '@dool2/i18n'
import { lang } from '../lang.js'

const catalog = messages({
  ko: {
    // pay-method sheet
    issuer: '카드사',
    register: '등록',
    // + menu
    // message sheet
    copy: '복사',
    copied: '복사했어요',
    saveToLibrary: '보관함에 남기기',
    savedToLibrary: '보관함에 남겼어요',
    copyFailed: '복사하지 못했어요',
    close: '닫기',
    // Dool2 panel
    viewScreen: '두리 화면 보기',
    answering: '대답하는 중',
    receiving: 'PC에서 받는 중…',
    waiting: '기다려요',
    rejected: '거절했어요',
    expired: '시간이 지났어요',
    approved: '승인했어요',
    myPc: '내 PC',
    name: '두리',
    working: '일하는 중',
    resting: '쉬는 중',
    // approval sheet
    loading: '불러오는 중…',
    rowWhat: '무엇을',
    rowWhere: '어디서',
    rowUrl: '주소',
    rowKnow: '알아 두기',
    rowCancel: '취소 조건',
    rowButton: '누를 버튼',
    rowFile: '파일',
    rowList: (n: number | undefined) => `목록 ${n}개`,
    pcScreen: 'PC 화면',
    expiredLong: '승인 시간이 지났어요',
    handled: '처리했어요',
    hintFile: '목록이 맞는지 봐 주세요. 승인하면 두리가 이 목록대로만 하고, 덮어쓰거나 지우지 않아요.',
    hintPc: '승인하면 두리가 바로 해요.',
    hintPrint: '파일과 매수가 맞는지 봐 주세요. 승인하면 두리가 이 파일만 프린터로 보내요.',
    hintMoney:
      '"얼마"·"무엇을"은 두리가 읽어 적은 것이라 화면과 맞는지 봐 주세요. 승인하면 두리가 이 버튼 하나만 눌러요.',
    reject: '거절',
    holdAllow: '꾹 눌러 허용',
    holdApprove: '꾹 눌러 승인',
    allowed: '허용했어요',
  },
  en: {
    issuer: 'Card issuer',
    register: 'Add',
    copy: 'Copy',
    copied: 'Copied',
    saveToLibrary: 'Save to library',
    savedToLibrary: 'Saved to library',
    copyFailed: 'Couldn’t copy',
    close: 'Close',
    viewScreen: 'View Dool2’s screen',
    answering: 'Replying',
    receiving: 'Getting it from your PC…',
    waiting: 'Waiting',
    rejected: 'Declined',
    expired: 'Expired',
    approved: 'Approved',
    myPc: 'My PC',
    name: 'Dool2',
    working: 'working',
    resting: 'resting',
    loading: 'Loading…',
    rowWhat: 'What',
    rowWhere: 'Where',
    rowUrl: 'Address',
    rowKnow: 'Good to know',
    rowCancel: 'Cancellation',
    rowButton: 'Button to press',
    rowFile: 'Files',
    rowList: (n: number | undefined) => `${n} items`,
    pcScreen: 'PC screen',
    expiredLong: 'The approval time ran out',
    handled: 'Done',
    hintFile:
      'Check the list. If you approve, Dool2 does only what is on it, and never overwrites or deletes.',
    hintPc: 'If you approve, Dool2 does it right away.',
    hintPrint:
      'Check the file and number of copies. If you approve, Dool2 sends only this file to the printer.',
    hintMoney:
      'The amount and the action were read by Dool2, so check them against the screen. If you approve, Dool2 presses only this one button.',
    reject: 'Decline',
    holdAllow: 'Hold to allow',
    holdApprove: 'Hold to approve',
    allowed: 'Allowed',
  },
})

/** The catalog for the phone's language (read once at start). */
export const mdSheets = catalog(lang)
