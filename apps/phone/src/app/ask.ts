import { saveConv } from '../store.js'
import { chatVars } from './chat.js'
import { coreVars, send, st, tShell } from './core.js'
import { render, shell, shellVars, toast } from './shell.js'

// ── Requests ──

/** Send a request: show my message right away and send it to the PC */
export function ask(text: string) {
  const photo = st.attach
  const t = text.trim() || (photo ? tShell.photoDefault : '')
  if (!t || !st.online) return
  chatVars.awayFrom = undefined
  st.pending.push({ id: ++coreVars.pendingSeq, text: t, at: Date.now(), ...(photo ? { photo } : {}) })
  setTimeout(render, 12_500)
  st.draft = ''
  st.attach = undefined
  st.tab = 'chat'
  shellVars.stickToBottom = true
  render()
  void send({ kind: 'ask', text: t, ...(photo ? { image: photo } : {}) })
}

/** Shrinks a photo to a JPEG of at most 1024px and 300KB (so one relay message can carry it, ADR 0084) */
async function shrinkPhoto(file: File): Promise<string> {
  const bmp = await createImageBitmap(file)
  for (const [max, q] of [
    [1024, 0.78],
    [900, 0.65],
    [720, 0.55],
  ] as const) {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * scale)
    c.height = Math.round(bmp.height * scale)
    c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height)
    const data = c.toDataURL('image/jpeg', q).split(',')[1] ?? ''
    if (data.length < 300_000) return data
  }
  throw new Error(tShell.photoTooBig)
}

/** The composer's photo button: pick a photo (camera or gallery), shrink it, and keep it for the next message */
export function pickPhoto() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = async () => {
    const f = input.files?.[0]
    if (!f) return
    try {
      st.attach = await shrinkPhoto(f)
      st.overlay = undefined
      st.tab = 'chat'
      render()
      shell?.textarea.focus()
    } catch (e) {
      toast((e as Error).message)
    }
  }
  input.click()
}

let convSaveTimer: ReturnType<typeof setTimeout> | undefined
let convSavedLast = ''
/** Keeps the last 40 conversation lines on the phone (only when changed, batched for 1 second) */
export function keepConv() {
  if (!st.convLoaded) return
  const tail = st.conv.slice(-40)
  const sig = `${tail.length}:${tail.at(-1)?.id ?? ''}`
  if (sig === convSavedLast) return
  clearTimeout(convSaveTimer)
  convSaveTimer = setTimeout(() => {
    convSavedLast = sig
    void saveConv(tail).catch(() => undefined)
  }, 1000)
}
