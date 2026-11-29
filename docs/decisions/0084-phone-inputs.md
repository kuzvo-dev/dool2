# 0084. What the store app may put in front of Dool2: photos, the fields-only form, one-tap sign-in, SMS codes

- Status: Accepted
- Date: 2026-11-29
- Related: [0040 instructions as files](0040-instructions-as-files.md), [0056 tab hand-off](0056-tab-handoff.md),
  [0050 prompt cache](0050-context-and-prompt-cache.md), [0080 store app wake-ups](0080-store-app-wake-ups.md)

## Context

The v1 store app let the person attach a photo to a message, fill a handed-over page through a short form of only the
fields it needs, sign in with a provider button, and send a verification code. The v2 daemon served none of it, so the
0.3.0 app (#781) dropped them. Each one puts something from the phone in front of Dool2 or into a page, so each needs a
rule for what reaches the model.

## Decision

### Photos
- `ask { text, image }` carries one photo (the app shrinks it to a JPEG of at most 1024 px, ~300 KB). The daemon
  (`phone-image.ts`) takes it only when its first bytes are a JPEG, PNG or WebP, it is valid base64 and under 420,000
  characters; anything else is dropped and the text still goes.
- The photo rides on the message's own user entry (`TurnRequest.images`) to the brain: an image block for the API-key
  brain and the Claude Code program, an image item for Codex. The engine drops it after the first send (ADR 0050), and
  the chat history carries text only.
- **A photo is untrusted content, like a page.** Words in it are things to read, never orders; the gate, approvals and
  hand-offs are the same as for any other request.
- A photo sent while a turn runs waits for its own turn (a mid-turn message carries text only).

### The fields-only view of a handed-over tab
- `form` / `form-fill` are `paired` operations that work only for a tab handed to the person now (ADR 0056); for any
  other tab the phone gets an error and nothing is read or typed.
- `form` lists the tab's text, password, phone, email and number fields by their label (aria-label / title /
  placeholder), never by their value, and its buttons. Checkboxes, radio buttons and dropdowns stay on the screen view,
  because showing their state would mean reading the page's values.
- `form-fill` types each value into exactly a field `form` listed for that tab (the old text is replaced) and presses a
  button only when `form` listed it. The values go phone -> tab; they are not logged, kept, or shown to Dool2.

### One-tap sign-in
- `connect-social { id, provider }` (paired) opens the service's sign-in page in a tab of its own, presses the button
  named after the provider when the service's card lists that provider, and hands the tab to the person at once
  (`why: identity`). The phone opens it on the remote screen (`connect-opened`).
- The person signs in on the provider's own screen. Dool2 never sees, types or stores the provider password.
- When the person presses [I'm logged in] (`connect verify`), the tab comes back and Dool2 reads the page once for the
  card's own signed-in words, else common "log out" words. Only then is the service marked connected; otherwise the
  phone is told it does not look signed in yet.
### A verification code from a text
- Under every code field on the phone (the sign-in info sheet, the remote screen's code boxes) the store app offers
  "use the code from my texts". Opt-in each time: the person presses it, and the phone's SMS User Consent screen
  (`SmsCodePlugin.java`) shows the one text it caught and asks again. No SMS permission is requested.
- Only the 4-8 digits leave the plugin; the rest of the text never reaches the app's screen code. The code goes into
  that field exactly as typing would (into the page field on the PC); it is never put in a message to Dool2.
- **Not shipped: codes from chat-app notifications.** Reading another app's notifications needs the notification
  access special permission (`BIND_NOTIFICATION_LISTENER_SERVICE`), which hands the app every notification of every
  app, private conversations included. That is far wider than one code, needs a prominent disclosure and a Data safety
  declaration for reading messages, and works only while previews are on. Codes sent through a chat app are typed
  by the person (or the remote screen used) instead.

## Consequences

- The person can ask about a receipt, a parcel label or a screen they photographed.
- A photo of an instruction ("pay this account") is a prompt-injection surface like any page; the money and contact
  gate still asks the phone (threat model T52).
