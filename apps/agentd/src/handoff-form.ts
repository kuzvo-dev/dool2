// The "only the fields it needs" view of a tab handed to the person (ADR 0056, 0084). Instead of a tiny desktop page on
// the phone, the store app can show the handed-over tab's text fields and buttons as a short native form; what the
// person types there goes straight into those fields of that tab.
//
// - Only while the tab is handed over (the controller checks), and only into the fields this module listed for it.
// - Field values are never read: a field shows its label only (a password field never even its placeholder text), so
//   nothing the page already holds goes to the phone. What the person types goes phone -> tab, never to the model, a
//   log or the transcript.
// - Checkboxes, radio buttons and dropdowns are left to the screen view (their state cannot be read without reading
//   the page's values); the form says so through `RemoteForm.title` being the page title only.

import { SNAP_ROLE_WORDS as W } from '@dool2/browser'
import { parseNodes } from '@dool2/page-bridge'
import type { RemoteForm, RemoteFormButton, RemoteFormField, RemoteFormValue } from '@dool2/protocol'
import type { HandoffCaller } from './handoff.js'
import { CODE_LABEL_RE } from './locales/form.js'

/** Caps so one form stays one phone screen and one relay message. */
export const FORM_MAX_FIELDS = 12
export const FORM_MAX_BUTTONS = 6
const VALUE_MAX = 500

/** Role words the browser's snapshot writes (packages/browser locales/snapshot.ts), by what the form makes of them. */
const TEXT_ROLES = new Set([W.input, W.search, 'textbox', 'searchbox'])
const SECRET_ROLES = new Set([W.password, 'password'])
const BUTTON_ROLES = new Set([W.button, 'button'])

/** What one listed field is, kept so a fill can only reach exactly those refs with exactly that kind. */
interface Listed {
  kind: RemoteFormField['kind']
}

/** The form last listed per tab: the only refs a fill may type into or press. */
export class HandoffForms {
  readonly #listed = new Map<number, { fields: Map<string, Listed>; buttons: Set<string> }>()

  /** Read the handed-over tab's fields and buttons into a phone form. Labels only, never values. */
  async form(caller: HandoffCaller, tabId: number): Promise<RemoteForm> {
    const snap = (await caller.call('snapshot', { tabId, scope: 'full', mode: 'full' }, 20_000)) as {
      url?: string
      title?: string
      text?: string
    }
    const nodes = parseNodes(snap.text ?? '')
    const fields: RemoteFormField[] = []
    const buttons: RemoteFormButton[] = []
    const listed = new Map<string, Listed>()
    const pressable = new Set<string>()
    for (const n of nodes) {
      if ((TEXT_ROLES.has(n.role) || SECRET_ROLES.has(n.role)) && fields.length < FORM_MAX_FIELDS) {
        const secret = SECRET_ROLES.has(n.role)
        const kind = secret ? 'secret' : await inputKind(caller, tabId, n.ref)
        // The snapshot names a text field by its value when it has one; that is the page's data, so a field whose name
        // came from its value is shown without it. Only the label the describe call reads (aria-label / placeholder).
        const label = secret ? '' : await labelOf(caller, tabId, n.ref)
        // A verification-code field gets code boxes on the phone (and "use the code from my texts", ADR 0084)
        const code = !secret && kind !== 'email' && CODE_LABEL_RE.test(label)
        fields.push({ id: n.ref, kind, label: label || '', ...(code ? { code: true } : {}) })
        listed.set(n.ref, { kind })
      } else if (BUTTON_ROLES.has(n.role) && n.name && buttons.length < FORM_MAX_BUTTONS) {
        buttons.push({ id: n.ref, label: n.name.slice(0, 40) })
        pressable.add(n.ref)
      }
    }
    // The submit-looking button is the main one (the last button after the fields, as forms usually end with it).
    const main = buttons.at(-1)
    if (main) main.main = true
    this.#listed.set(tabId, { fields: listed, buttons: pressable })
    return {
      ...(snap.title ? { title: snap.title.slice(0, 80) } : {}),
      ...(snap.url ? { url: originOf(snap.url) } : {}),
      fields,
      buttons,
    }
  }

  /**
   * Type the person's values into the listed fields of the tab (each field's old text is replaced), then press the
   * named button when one was asked. Anything not listed for this tab is skipped. Values are passed on, never kept.
   */
  async fill(caller: HandoffCaller, tabId: number, values: unknown, press: unknown): Promise<void> {
    const listed = this.#listed.get(tabId)
    if (!listed) throw new Error('form-not-listed')
    for (const v of Array.isArray(values) ? (values as RemoteFormValue[]) : []) {
      const id = typeof v?.id === 'string' ? v.id : ''
      const field = listed.fields.get(id)
      if (!field || typeof v.value !== 'string') continue
      await caller.call('type', { tabId, ref: id, text: v.value.slice(0, VALUE_MAX) }, 20_000)
    }
    if (typeof press === 'string' && listed.buttons.has(press)) {
      await caller.call('click', { tabId, ref: press }, 20_000)
      // The page moved on: the old refs no longer mean the same thing.
      this.#listed.delete(tabId)
    }
  }

  /** Forget a tab's form (its hand-off ended). */
  forget(tabId: number): void {
    this.#listed.delete(tabId)
  }
}

/** A text field's kind from its HTML type: tel / email / number get the phone's own keyboard. */
async function inputKind(
  caller: HandoffCaller,
  tabId: number,
  ref: string,
): Promise<RemoteFormField['kind']> {
  const d = (await caller.call('describe', { tabId, ref }, 10_000).catch(() => undefined)) as
    | { type?: string }
    | undefined
  const t = d?.type ?? ''
  return t === 'tel' ? 'tel' : t === 'email' ? 'email' : t === 'number' ? 'number' : 'text'
}

/** A field's label as the page labels it (aria-label / title / placeholder), never its value. */
async function labelOf(caller: HandoffCaller, tabId: number, ref: string): Promise<string> {
  const d = (await caller.call('describe', { tabId, ref }, 10_000).catch(() => undefined)) as
    | { name?: string; near?: string }
    | undefined
  return String(d?.name || d?.near || '').slice(0, 60)
}

function originOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}
