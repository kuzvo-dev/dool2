// Dool2's own browser, part 3: the daemon's browser caller backed by the downloaded hidden Chromium, no extension (ADR 0046).
//
// The daemon's browser tools talk to one object with `call(cmd, args, timeoutMs)` (see BrowserCaller in apps/daemon). Until
// now that was the extension bridge (bridge.ts). This caller answers the same way, but drives Dool2's own Chromium over the
// DevTools pipe (chromium-launch.ts). It keeps a tab registry mapping a numeric tabId to a ChromiumPage, assigning
// incrementing ids the way the extension does, so the daemon's parseRefs and result shapes keep working unchanged.
//
// This slice adds INTERACTION on top of read-only browsing: click (by ref or by a point), type, press (keys), hover, scroll,
// navigate/back and pdf (Page.printToPDF — cleaner than a print dialog, nothing pops up). A ref `eN` from a snapshot is
// bound to its element when the snapshot is taken (backendNodeId + the frame document's loaderId, see RefBinding), and an
// action first checks the live node still has the same role and name, so a page that changed since the snapshot never
// turns a ref into a click on some other element.
// Frames are handled: the snapshot walks the top document and each child frame (same-process frames on the page session,
// cross-origin OOPIFs on their own auto-attached session), emitting frame-qualified refs (`f1e2`) that click/type/hover/
// scroll resolve back to the right frame and offset to a top-level point — needed for Korean simple-identity (gov/bank)
// login widgets and payment windows that live inside iframes. Still not here (they throw a clear error naming the command):
// vault fill, dropdown options/choose, element shots and form read. Popups are adopted as hidden tabs, and print,
// downloads, file choosers and permission prompts never show on screen (see ActionReceipt).
//
// It also adds the DATA path: `fetch` runs the site's own window.fetch inside the page's main world under the user's
// live session (cookies), so a skill can call a site's internal API instead of clicking through the UI — the biggest
// speed win (click-free reads). See the `fetch` method and fetchExpr below.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Lang } from '@dool2/i18n'
import { ChromiumInstall, chromiumPaths } from './chromium.js'
import { HIDDEN_WINDOW, launchChromium } from './chromium-launch.js'
import { SNAP_ROLE_WORDS } from './locales/snapshot.js'

/** A page of Dool2's browser, as this caller uses it (ChromiumPage satisfies it; tests inject a stub) */
export interface CdpPageLike {
  readonly targetId: string
  /** The flat-session id of this page (for matching DevTools events to a tab). ChromiumPage has it; a stub may omit it */
  readonly sessionId?: string
  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>
  navigate(url: string): Promise<unknown>
  evaluate<T = unknown>(expression: string, timeoutMs?: number): Promise<T>
  close(): Promise<unknown>
}

/** A running Dool2 browser, as this caller uses it (ChromiumBrowser satisfies it; tests inject a stub) */
export interface CdpBrowserLike {
  readonly running: boolean
  openPage(url?: string): Promise<CdpPageLike>
  close(graceMs?: number): Promise<void>
  /**
   * Settles when the browser process is gone — also when it closed itself after its idle period (chromium-launch.ts).
   * ChromiumBrowser has it; a stub may omit it (then a dead browser is noticed on the next command via `running`).
   */
  readonly exited?: Promise<unknown>
  /** DevTools events (method, params, sessionId); returns an unsubscribe. Optional: a stub may leave it out */
  onEvent?(fn: (method: string, params: Record<string, unknown>, sessionId?: string) => void): () => void
  /**
   * A DevTools command on a specific flat session (a cross-origin child frame's own session). ChromiumBrowser.send has
   * exactly this shape; a stub may omit it, in which case cross-origin frames are simply not walked.
   */
  send?<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs?: number,
  ): Promise<T>
}

export interface CdpBrowserCallerOptions {
  /** Dool2 data folder: the downloaded Chromium and its own profile live here */
  dataDir: string
  /** Language for the install progress/errors people may read */
  lang?: () => Lang
  platform?: NodeJS.Platform
  /** Readies the Chromium build (downloads on first use). Default: a ChromiumInstall for this data folder */
  install?: ChromiumInstall
  /** Starts a browser (swapped in tests). Default: ensure the build, then launch it hidden */
  launch?: () => Promise<CdpBrowserLike>
  /** How long the default browser may sit unused before it closes itself (default 5 minutes; tests shorten it) */
  idleMs?: number
}

/** Commands this caller answers. Others throw until a later PR */
const SUPPORTED = [
  'open',
  'tabs',
  'focus',
  'close',
  'snapshot',
  'screenshot',
  'navigate',
  'back',
  'click',
  'input',
  'type',
  'press',
  'hover',
  'scroll',
  'pdf',
  'fetch',
  'screencast',
  'remote',
  'describe',
] as const

/**
 * Commands that change the page (or the viewport), so the next snapshot must re-walk rather than trust its cache. Listed
 * here so the cache is invalidated in one place, whatever the command does. `fetch` reads under the session and never
 * touches the DOM, so it is not here; a real DOM change the site makes on its own is caught by the signature probe.
 */
/**
 * Page hooks for things that would otherwise pop up on the person's screen or hang a hidden page. The MAIN-world part
 * replaces window.print (a modal print dialog that blocks the page) and wraps the permission requests (location,
 * notifications, camera/microphone) so each one fires a DOM event; the page still gets its normal answer (denied,
 * see DENIED_PERMISSIONS). The ISOLATED-world part ('dool2', the same world the caller's own code runs in) counts those
 * events, so the caller can read them after an action without Runtime.enable. `EV` is a per-launch event name.
 */
function mainHooks(ev: string): string {
  return `(function(){
  var fire = function(kind){ try { document.dispatchEvent(new Event(${JSON.stringify(ev)} + ':' + kind)); } catch (e) {} };
  try { window.print = function print(){ fire('print'); }; } catch (e) {}
  try {
    var g = navigator.geolocation;
    if (g){
      var gp = g.getCurrentPosition, wp = g.watchPosition;
      g.getCurrentPosition = function getCurrentPosition(){ fire('location'); return gp.apply(g, arguments); };
      g.watchPosition = function watchPosition(){ fire('location'); return wp.apply(g, arguments); };
    }
  } catch (e) {}
  try {
    if (window.Notification && Notification.requestPermission){
      var rp = Notification.requestPermission;
      Notification.requestPermission = function requestPermission(){ fire('notifications'); return rp.apply(Notification, arguments); };
    }
  } catch (e) {}
  try {
    var md = navigator.mediaDevices;
    if (md && md.getUserMedia){
      var gum = md.getUserMedia;
      md.getUserMedia = function getUserMedia(){ fire('camera or microphone'); return gum.apply(md, arguments); };
    }
  } catch (e) {}
})()`
}
function isolatedHooks(ev: string): string {
  return `(function(){
  var kinds = ['print', 'location', 'notifications', 'camera or microphone'];
  window.__dool2Seen = window.__dool2Seen || [];
  kinds.forEach(function(k){
    document.addEventListener(${JSON.stringify(ev)} + ':' + k, function(){ window.__dool2Seen.push(k); }, true);
  });
})()`
}

/** Read and clear what the hooks saw (runs in the isolated world) */
const SEEN_EXPR = `(function(){ var s = window.__dool2Seen || []; window.__dool2Seen = []; return s; })()`

/** Permissions every site is denied by default, so no prompt can ever wait on a hidden window */
const DENIED_PERMISSIONS = [
  'geolocation',
  'notifications',
  'camera',
  'microphone',
  'midi',
  'clipboard-read',
  'display-capture',
]

/** Commands that do not open an idle-closed tab again (they do not need its page) */
const NO_REOPEN = new Set(['open', 'close', 'tabs', 'focus'])

const ACTING_COMMANDS = new Set(['navigate', 'back', 'click', 'input', 'type', 'press', 'hover', 'scroll'])

/**
 * The data path. Default cap on a fetched body (bytes ≈ chars): 2 MB. Big enough for a site's JSON API response, small
 * enough that one call never pulls an unbounded download over the DevTools pipe. The in-page code caps first (bounded
 * transfer) and the caller re-enforces this defensively. Override per call with args.maxBytes.
 */
const DEFAULT_FETCH_CAP = 2 * 1024 * 1024
/** Default wall-clock for a fetch (the in-page AbortController fires at this; the pipe call waits a touch longer). */
const DEFAULT_FETCH_TIMEOUT = 30_000

/**
 * Frame guards, so a page full of ad/tracker iframes never explodes a snapshot. Depth/breadth caps bound the DOM-walk
 * work; a frame whose owner box is smaller than MIN_FRAME_PX in either dimension (or hidden) is skipped (and with it its
 * subtree) — ad slots, 1×1 beacons and display:none frames carry nothing a user acts on.
 */
const MAX_FRAMES = 24 // total documents walked, counting the top one
const MAX_FRAME_DEPTH = 5 // how deep the iframe nesting is followed
const MIN_FRAME_PX = 24 // frames narrower/shorter than this are treated as decorative and skipped

/**
 * Fast snapshots (fast internals). A snapshot defaults to the current viewport, returns a compact diff when the page
 * barely changed, and is cached per tab so a repeat with no change costs no DOM walk. None of this touches the mark/ref
 * string format: viewport scoping only changes which marks are listed (every interactive element still gets its stable
 * `eN`/`fMeN`, counted in the same DFS order, so a ref from any earlier snapshot still clicks), the diff reuses the exact
 * mark substrings from the last walk, and the cache is an optimization only — a forced full snapshot always re-walks.
 */
type SnapScope = 'viewport' | 'full'
type SnapMode = 'auto' | 'full' | 'diff'
/**
 * How many changed marks still counts as "barely changed" in `mode:'auto'`: at or below this, auto returns a compact
 * diff naming the changed refs; above it, auto returns the full list (and says the page changed a lot). A small constant
 * — a click usually flips a handful of marks (a button label, a new row), a navigation flips most of them.
 */
const DIFF_THRESHOLD = 8

/** The result shape of a snapshot (the extension shape plus the fast-internals fields `scope`/`mode`/`cached`). */
interface SnapshotResult {
  tabId: number
  url: string
  title: string
  text: string
  truncated: boolean
  captcha: boolean
  /** Which part of the document was listed: the current viewport (default) or the whole page */
  scope: SnapScope
  /** What the text is: the full list, or a compact diff from the last snapshot */
  mode: 'full' | 'diff'
  /** Present and true only when this came straight from the cache (no DOM walk) */
  cached?: boolean
  dialogNotes?: SiteDialog[]
}

/** The last snapshot kept per tab, for the diff baseline and the no-change cache. `text` is the full walk (with notes). */
interface LastSnap {
  /** The full stitched walk text that was cached (what a cache hit returns, and the diff baseline's source) */
  text: string
  /** ref → its exact mark substring (e.g. `[e3 button "OK"]`), so a diff reuses byte-identical marks, never re-synthesizing them */
  marks: Map<string, string>
  /** Cheap page signature (url + element count + visible-text hash); a later probe equal to it means no change */
  signature: string
  /** The scope this snapshot was taken at; a cache hit or diff baseline only applies when the next call matches it */
  scope: SnapScope
}

/** One screencast frame delivered to an onScreencastFrame subscriber: base64 image bytes + its mime type. */
export interface ScreencastFrame {
  data: string
  mime: string
}

/** A site dialog, as the daemon's SiteDialog expects it (browser-tools.ts) */
interface SiteDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'
  message: string
  url: string
  defaultPrompt?: string
}

/**
 * Where a frame-qualified ref (`fMeN`) resolves: which CDP session owns that frame, the DevTools frameId, and the
 * absolute offset of the frame's viewport origin on the top page (so an element's frame-relative centre becomes a
 * top-level click point). Built per snapshot and stored on the tab, exactly so a later click/type can find the frame
 * again (the frame→session+offset map the plan calls for). sessionId is undefined for same-process frames (they ride
 * the page session) and a child session id for a cross-origin OOPIF.
 */
interface FrameLoc {
  frameId: string
  sessionId?: string
  offsetX: number
  offsetY: number
}

/** A child iframe/frame element box, as FRAME_WALK_FN reports it for its own document (viewport-relative) */
interface FrameBox {
  x: number
  y: number
  w: number
  h: number
  visible: boolean
}

/** One frame's walk, as walkFrame returns it: the text and boxes plus each counted ref's role/name and node */
interface FrameWalk {
  text: string
  frames: FrameBox[]
  above: number
  below: number
  /** [role, name] of e1, e2, … in order */
  meta: [string, string][]
  /** 0-based element index → backendNodeId (for those that were bound) */
  nodes: Map<number, number>
}

interface Tab {
  page: CdpPageLike
  url: string
  title: string
  /** JS dialogs this caller closed by itself since the last snapshot (reported so the daemon/AI can react) */
  dialogNotes?: SiteDialog[]
  /** DevTools session id → the frame it drives, for cross-origin (OOPIF) child frames auto-attached on this tab */
  frameSessions: Map<string, string>
  /** prefix (`f1`, `f2`, …) → where that frame resolves; rebuilt on every snapshot so refs stay in step with the walk */
  frames?: Map<string, FrameLoc>
  /** The last snapshot (diff baseline + no-change cache). Cleared implicitly by `snapDirty` on any acting call */
  lastSnap?: LastSnap
  /** Set by every acting call (navigate/click/type/press/hover/scroll/input/back) so the next snapshot re-walks */
  snapDirty?: boolean
  /** ref → the element it was bound to at the last snapshot (rebuilt by every walk; see RefBinding) */
  refs?: Map<string, RefBinding>
  /** frameId → the execution context of Dool2's isolated world in that frame, reused until the frame navigates */
  worlds: Map<string, number>
  /** The top document's frameId (constant for a tab's lifetime) */
  topFrameId?: string
  /** What happened on this tab while the current acting command ran (see ActionReceipt) */
  log?: ActionLog
  /** The last file chooser the page opened (intercepted, so nothing showed); its input's backendNodeId */
  fileChooser?: { mode: string; backendNodeId?: number }
  /** The tab that opened this one (a popup adopted from window.open / target=_blank) */
  openerTabId?: number
  /** The top document (loaderId) that has drawn a frame, so pointer input can land on it (see waitFirstFrame) */
  paintedLoader?: string
}

/** What an acting command saw happen, collected from DevTools events while it ran */
interface ActionLog {
  navigated: boolean
  popups: { tabId: number; url: string }[]
  dialog?: SiteDialog
  downloads: Download[]
  fileChooser?: { mode: string }
  /** Popups still being adopted when the action ended (awaited briefly before the receipt) */
  adopting: Promise<unknown>[]
}

/** A file the page downloaded into Dool2's downloads folder */
interface Download {
  file: string
  url: string
  state: 'in progress' | 'completed' | 'canceled'
}

/**
 * What an acting command (navigate/back/click/input/type/press/hover/scroll) did, beyond its own result — so the
 * reader knows without another snapshot whether the page moved, something opened, or a file was produced. Nothing of
 * it ever showed on the person's screen: popups are adopted as hidden tabs, dialogs are closed, print becomes a PDF,
 * downloads land in Dool2's folder, the file chooser and permission prompts are intercepted.
 */
export interface ActionReceipt {
  /** The top document navigated (a new document, or a same-document URL change) */
  navigated: boolean
  /** New windows the page opened (window.open, target=_blank), adopted as hidden tabs */
  popups: { tabId: number; url: string }[]
  /** A JS dialog the page showed, closed by Dool2 (dismissed; leave-page prompts accepted) */
  dialog?: SiteDialog
  /** A file the page downloaded, into Dool2's downloads folder */
  download?: Download
  /** The page's visible content (url, elements or text) differs from before the command */
  changed: boolean
  /** The navigation did not finish by its deadline and loading was stopped (its note) */
  stopped?: string
  /** window.print() was called: the page was saved as a PDF instead of showing the print dialog */
  printed?: { file: string; pages: number }
  /** The page opened a file chooser (intercepted, nothing showed); `mode` is selectSingle/selectMultiple */
  fileChooser?: { mode: string }
  /** Permissions the page asked for (location, notifications, camera/microphone), all denied by default */
  permissions?: string[]
}

/**
 * What a ref meant when the snapshot listed it, so an action later lands on THAT element and never on whatever now
 * happens to be the Nth one (a banner inserted above it would otherwise shift every ref onto a different button, a pay
 * button included). Bound at snapshot time: the element's backendNodeId (DOM.describeNode on the walked element) and
 * the loaderId of its frame's document, plus the role and accessible name it was listed with. Before a click/type/
 * hover/scroll the live node must still be attached, shown and have the same role and name; if the document changed,
 * the ref is looked for again by role and name (at most twice) and only an unambiguous match is used.
 */
interface RefBinding {
  /** 1-based index among the frame's interactive elements at snapshot time (the N of eN) */
  index: number
  role: string
  name: string
  frameId: string
  /** The frame document's loaderId at snapshot time; a different one now means the frame navigated */
  loaderId?: string
  /** The element's backendNodeId; absent when binding was skipped (past MAX_BOUND_REFS) or after a re-find */
  backendNodeId?: number
}

/** At most this many elements per frame get a backendNodeId per snapshot (in-view ones first); the rest fall back to
 * their index plus the same role+name check. Bounds the DOM.describeNode calls a link-heavy page costs. */
const MAX_BOUND_REFS = 400

/** What PREP_FN reports */
interface PrepResult {
  found?: boolean
  match?: boolean
  count?: number
  connected?: boolean
  shown?: boolean
  role?: string
  name?: string
  index?: number
  x?: number
  y?: number
  w?: number
  h?: number
  scroll?: { target: string; before: number; after: number; max: number; atEnd: boolean }
}

/** A ref's label for messages: `e5 (<role> "<name>")` */
function refLabel(ref: string, b: { role: string; name: string }): string {
  return `${ref} (${b.role}${b.name ? ` "${b.name}"` : ''})`
}

/** Why a bound element no longer matches, in words for the result */
function mismatchWhy(prep: PrepResult | undefined): string {
  if (!prep?.found || prep.connected === false) return 'the element was removed'
  if (prep.shown === false) return 'the element is hidden now'
  return `the element there now reads ${prep.role || 'plain text'}${prep.name ? ` "${prep.name}"` : ''}`
}

/**
 * How a navigation ended (open, navigate, back): `loaded`; `stopped` (content was there but it was still loading at
 * the deadline, so loading was stopped); `not-loaded` (nothing usable by the deadline, stopped); `failed` (the
 * browser could not open it at all, with Chromium's errorText). `note` says it in a sentence for the reader.
 */
interface LoadResult {
  url: string
  outcome: 'loaded' | 'stopped' | 'not-loaded' | 'failed'
  note: string
  errorText?: string
}

function notLoadedNote(timeoutMs: number): string {
  return `The page did not load within ${Math.max(1, Math.round(timeoutMs / 1000))} s; loading was stopped. The site may be slow or down; try again, or read what is there.`
}

/** A ref parsed into its frame prefix (`''` for the top document, `f1`/`f2`/… for a frame) and element index */
function parseRef(ref: string): { prefix: string; index: number } | null {
  const m = /^(f\d+)?e(\d+)$/.exec(ref)
  if (!m) return null
  const index = Number(m[2])
  if (!index) return null
  return { prefix: m[1] ?? '', index }
}

/**
 * Parse a walk's inline marks into `ref → exact mark substring`, in document order. Mirrors the daemon's parseRefs and
 * page-bridge's parseNodes (a ref `eN`/`fMeN`, then the bracket up to its `]`), but keeps the WHOLE mark string so a diff
 * can reuse it byte-for-byte rather than re-synthesizing role/name. The per-frame note lines carry no `[` so they are
 * never mistaken for a mark. A duplicate ref cannot occur within one walk (each `eN` is assigned once).
 */
function parseMarks(text: string): Map<string, string> {
  const marks = new Map<string, string>()
  const re = /\[((?:f\d+)?e\d+) [^\]]*\]/g
  for (let m = re.exec(text); m !== null; m = re.exec(text)) marks.set(m[1] as string, m[0])
  return marks
}

/** What changed between two mark maps (by stable ref): refs added, removed, or whose mark string differs */
interface MarkDiff {
  added: string[]
  removed: string[]
  changed: string[]
  count: number
}

/** Diff two mark maps on their stable refs + exact mark string (role+name+value all live in the mark). Deterministic. */
function diffMarks(prev: Map<string, string>, cur: Map<string, string>): MarkDiff {
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const ref of cur.keys()) {
    if (!prev.has(ref)) added.push(ref)
    else if (prev.get(ref) !== cur.get(ref)) changed.push(ref)
  }
  for (const ref of prev.keys()) if (!cur.has(ref)) removed.push(ref)
  return { added, removed, changed, count: added.length + removed.length + changed.length }
}

/**
 * Render a compact diff. Changed/added entries carry their exact (byte-identical) mark so the brain can still click them
 * and page-bridge still parses them; removed entries name only the ref. No brackets appear outside a real mark, so a
 * reader (or parseNodes) sees exactly the refs that still exist.
 */
function renderDiff(diff: MarkDiff, cur: Map<string, string>, newText: string[] = []): string {
  const text = newText.length ? `\nnew text:\n${newText.join('\n')}` : ''
  if (diff.count === 0) return `(diff) ${newText.length ? 'no ref changed' : 'unchanged'}${text}`
  const seg: string[] = []
  if (diff.changed.length) seg.push(`changed ${diff.changed.map((r) => cur.get(r)).join(' ')}`)
  if (diff.added.length) seg.push(`added ${diff.added.map((r) => cur.get(r)).join(' ')}`)
  if (diff.removed.length) seg.push(`removed ${diff.removed.join(', ')}`)
  return `(diff) ${seg.join('; ')}${text}`
}

/** At most this many new text lines (and characters) ride along in a diff */
const DIFF_TEXT_LINES = 20
const DIFF_TEXT_CHARS = 2_000

/**
 * The text lines of a walk that were not in the previous walk (marks stripped, so a ref never appears twice), capped.
 * A diff carries them so a change with no ref change — a price, "payment complete" — is not reported as "unchanged".
 */
function newTextLines(prev: string, cur: string): string[] {
  const strip = (line: string) =>
    line
      .replace(/\[(?:f\d+)?e\d+ [^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const before = new Set(prev.split('\n').map(strip))
  const out: string[] = []
  let chars = 0
  for (const raw of cur.split('\n')) {
    const line = strip(raw)
    if (!line || before.has(line) || /^\[frame f\d+\]$/.test(line)) continue
    if (out.length >= DIFF_TEXT_LINES || chars + line.length > DIFF_TEXT_CHARS) {
      out.push('…')
      break
    }
    out.push(line)
    chars += line.length
  }
  return out
}

/**
 * The page-signature probe (see pageSignature): url, element count, and a 32-bit FNV-1a hash of the visible text of
 * the top document and its same-origin frames (a cross-origin frame cannot be read from here; it counts by its url).
 */
const SIGNATURE_EXPR = `(function(){
  var h = 0x811c9dc5;
  function mix(s){ for (var i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } }
  function doc(d, depth){
    mix(String((d.body && d.body.innerText) || ''));
    if (depth > 3) return;
    var fs = d.querySelectorAll('iframe, frame');
    for (var i = 0; i < fs.length && i < 24; i++){
      var cd = null;
      try { cd = fs[i].contentDocument; } catch (e) {}
      if (cd) doc(cd, depth + 1); else mix('|' + (fs[i].getAttribute('src') || ''));
    }
  }
  doc(document, 0);
  return { u: location.href, n: document.getElementsByTagName('*').length, h: (h >>> 0).toString(36) };
})()`

/**
 * The viewport affordance: a one-line note of how many interactive marks sit out of view, so the brain knows to scroll
 * or ask for the full list. Empty for `scope:'full'` (nothing is hidden) or when everything in-view fits. No brackets,
 * so it is never read as a mark.
 */
function moreNote(scope: SnapScope, above: number, below: number): string {
  if (scope !== 'viewport') return ''
  const a = Number.isFinite(above) ? Math.max(0, Math.floor(above)) : 0
  const b = Number.isFinite(below) ? Math.max(0, Math.floor(below)) : 0
  if (!a && !b) return ''
  const bits: string[] = []
  if (b) bits.push(`+${b} more below`)
  if (a) bits.push(`+${a} more above`)
  return `\n${bits.join(', ')} — scroll or snapshot full`
}

/** The flat DFS order of a frame tree, parent before children, with each frame's position among its siblings */
interface WalkFrame {
  ordinal: number
  frameId: string
  loaderId?: string
  parentOrdinal: number | null
  childIndex: number
  depth: number
}

interface FrameTreeNode {
  frame: { id: string; loaderId?: string }
  childFrames?: FrameTreeNode[]
}

/**
 * Flatten a Page.getFrameTree into a DFS pre-order list (the top document is ordinal 0, so its prefix is `''`). Bounded
 * by MAX_FRAMES (total) and MAX_FRAME_DEPTH (nesting), so an ad-heavy page cannot blow up the walk. Each frame keeps the
 * ordinal of its parent and its index among that parent's children, which lines up with the parent document's
 * `querySelectorAll('iframe, frame')` order (FRAME_WALK_FN.frames) for offsetting and skipping.
 */
function flattenFrames(root: FrameTreeNode, caps: { maxFrames: number; maxDepth: number }): WalkFrame[] {
  const out: WalkFrame[] = []
  let ordinal = 0
  const visit = (node: FrameTreeNode, parentOrdinal: number | null, depth: number, childIndex: number) => {
    if (out.length >= caps.maxFrames) return
    const o = ordinal++
    out.push({
      ordinal: o,
      frameId: node.frame.id,
      loaderId: node.frame.loaderId,
      parentOrdinal,
      childIndex,
      depth,
    })
    if (depth >= caps.maxDepth) return
    const kids = node.childFrames ?? []
    for (let i = 0; i < kids.length; i++) {
      if (out.length >= caps.maxFrames) break
      visit(kids[i] as FrameTreeNode, o, depth + 1, i)
    }
  }
  visit(root, null, 0, -1)
  return out
}

/** A function that runs a DevTools command on one session (the page's own, or a child frame's) */
type SessionSend = <T extends Record<string, unknown> = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
) => Promise<T>

/**
 * The one isolated world Dool2 runs its own page code in (snapshot walks, ref resolving, readiness and url/title probes,
 * the page signature, back). The page's own scripts cannot see or change it, and it needs no Runtime.enable. The only
 * code that runs in the page's MAIN world is the data-path fetch, on purpose (the site's own window.fetch; see fetchExpr).
 */
const WORLD_NAME = 'dool2'

/**
 * DevTools commands Dool2 never sends to a page or frame session. A site can notice each of them (Runtime.enable starts
 * reporting execution contexts and console calls, which bot checks probe for; Console/Log do the same for messages), and
 * nothing here needs them: page code runs through Page.createIsolatedWorld + Runtime.callFunctionOn.
 */
const DETECTABLE_COMMANDS = new Set(['Runtime.enable', 'Console.enable', 'Log.enable'])

/** Throws for a command sites can notice (see DETECTABLE_COMMANDS). Every page and frame send goes through this */
export function assertUndetectable(method: string): void {
  if (DETECTABLE_COMMANDS.has(method))
    throw new Error(
      `Dool2's browser does not send ${method} to a page: sites can notice it. Page code runs in the isolated world.`,
    )
}

/** Wraps a page so every DevTools command on it passes {@link assertUndetectable} first */
export function guardPage(page: CdpPageLike): CdpPageLike {
  return {
    get targetId() {
      return page.targetId
    },
    get sessionId() {
      return page.sessionId
    },
    send<T extends Record<string, unknown> = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<T> {
      try {
        assertUndetectable(method)
      } catch (err) {
        return Promise.reject(err)
      }
      return page.send<T>(method, params, timeoutMs)
    },
    navigate: (url) => page.navigate(url),
    evaluate: (expression, timeoutMs) => page.evaluate(expression, timeoutMs),
    close: () => page.close(),
  }
}

/** A DevTools error meaning the execution context is gone (the frame navigated), so a cached world must be recreated */
function lostContext(err: unknown): boolean {
  return /context/i.test(err instanceof Error ? err.message : String(err))
}

/**
 * Shared in-page helpers: the role test, the visibility test and findNth. Both the snapshot walk and the ref resolver embed
 * this, so the DFS that assigns `eN` and the DFS that finds eN count interactive elements in the exact same order. `R` (the
 * Korean role words) is a parameter of whatever function embeds this. findNth returns the Nth interactive element's node
 * (never leaves the page — the embedding function reads from it and returns primitives only).
 */
const WALK_HELPERS = `
  var SKIP = {script:1, style:1, noscript:1, template:1, svg:1, head:1, iframe:1};
  function roleOf(el){
    var tag = el.tagName.toLowerCase();
    var type = (el.getAttribute('type') || '').toLowerCase();
    var aria = (el.getAttribute('role') || '').toLowerCase();
    if (aria === 'presentation' || aria === 'none') return null;
    if (tag === 'a' && el.hasAttribute('href')) return R.link;
    if (aria === 'link') return R.link;
    if (tag === 'button' || aria === 'button') return R.button;
    if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset' || type === 'image')) return R.button;
    if (tag === 'select' || aria === 'listbox') return R.select;
    if (tag === 'textarea') return R.input;
    if (tag === 'input'){
      if (type === 'hidden') return null;
      if (type === 'password') return R.password;
      if (type === 'search') return R.search;
      if (type === 'checkbox') return R.checkbox;
      if (type === 'radio') return R.radio;
      return R.input;
    }
    if (aria === 'checkbox') return R.checkbox;
    if (aria === 'radio') return R.radio;
    if (aria === 'switch') return R.switch;
    if (aria === 'tab') return R.tab;
    if (aria === 'menuitem' || aria === 'menu') return R.menu;
    if (aria === 'option') return R.option;
    if (aria === 'textbox' || aria === 'searchbox') return aria === 'searchbox' ? R.search : R.input;
    return null;
  }
  function visible(el){
    var st = el.ownerDocument.defaultView.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    return true;
  }
  function nameOf(el, role){
    var s = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '';
    if (!s && role !== R.password){
      var tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') s = el.getAttribute('value') || el.getAttribute('placeholder') || '';
    }
    if (!s && role === R.password) s = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
    if (!s) s = (el.innerText || el.textContent || '');
    s = String(s).replace(/\\s+/g, ' ').trim().replace(/"/g, "'");
    if (s.length > 80) s = s.slice(0, 79) + '…';
    return s;
  }
  // Every visible interactive element in DFS order (the order eN is assigned in), each with its 1-based index
  function eachInteractive(visit){
    var n = 0, done = false;
    function go(node){
      if (done || node.nodeType !== 1) return;
      var el = node, tag = el.tagName.toLowerCase();
      if (SKIP[tag] || !visible(el)) return;
      var role = roleOf(el);
      if (role){ if (visit(el, ++n, role) === false) done = true; return; }
      for (var c = el.firstChild; c; c = c.nextSibling) go(c);
    }
    if (document.body) go(document.body);
  }
  function findNth(target){
    var hit = null;
    eachInteractive(function(el, i){ if (i === target){ hit = el; return false; } });
    return hit;
  }
  // The interactive elements that have exactly this role and name now (for finding a ref again after the page changed)
  function findAll(role, name){
    var out = [];
    eachInteractive(function(el, i, r){ if (r === role && nameOf(el, r) === name) out.push({ el: el, index: i }); });
    return out;
  }
`

/**
 * The DOM walk that builds a snapshot of ONE frame's document. Runs in an isolated world (no Runtime.enable on the page),
 * returns `{ text, frames }` where `text` carries inline ref marks `[<prefix>eN role "name"]` whose role words match the
 * daemon's SNAP_ROLES, and `frames` is the list of this document's own child iframe/frame element boxes in document order
 * (used by the caller to position and skip child frames). `prefix` is '' for the top document (refs `e1`, `e2`, …) and
 * `fM` for a child frame (refs `f1e1`, `f1e2`, …), so a ref stays globally unique across frames while the per-frame element
 * counting is identical to the top walk (findNth below counts the same way inside each frame). Interactive elements get a
 * stable eN within their frame; names come from aria-label/title/alt/value/text (trimmed, quotes → single, capped). Password
 * field values are never emitted. The walk itself does NOT descend into iframes (SKIP lists iframe); each frame is walked in
 * its own context and stitched together by the caller.
 */
const FRAME_WALK_FN = `function(maxChars, R, prefix, scope){
  ${WALK_HELPERS}
  var n = 0, out = '', above = 0, below = 0;
  // Every counted element, in eN order, and its [role, name, listed] — the caller binds each ref to its element
  var els = [], meta = [];
  var viewportOnly = scope !== 'full';
  var vh = window.innerHeight || document.documentElement.clientHeight || 0;
  var vw = window.innerWidth || document.documentElement.clientWidth || 0;
  // In (or intersecting) the current viewport. Used only to decide what to LIST in viewport scope; it never changes the
  // eN counting (every visible interactive element is counted either way), so a ref stays stable across scopes.
  function inView(el){
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  }
  function block(el){
    var d = el.ownerDocument.defaultView.getComputedStyle(el).display;
    return d === 'block' || d === 'flex' || d === 'grid' || d === 'list-item' || d === 'table' || d === 'table-row';
  }
  function walk(node){
    if (out.length > maxChars + 2000) return;
    if (node.nodeType === 3){
      if (viewportOnly && node.parentElement && !inView(node.parentElement)) return;
      var t = node.textContent.replace(/\\s+/g, ' ');
      if (t.trim()) out += t;
      return;
    }
    if (node.nodeType !== 1) return;
    var el = node;
    var tag = el.tagName.toLowerCase();
    if (SKIP[tag]) return;
    if (!visible(el)) return;
    var role = roleOf(el);
    if (role){
      var id = (prefix || '') + 'e' + (++n); // always counted — eN is assigned in DFS order whatever the scope
      var name = nameOf(el, role);
      var listed = !(viewportOnly && !inView(el));
      els.push(el);
      meta.push([role, name, listed ? 1 : 0]);
      if (!listed){
        // Out of view: do not list it, but tally it so the caller can note "+N more above/below". The ref still exists.
        if (el.getBoundingClientRect().top >= vh) below++; else above++;
        return;
      }
      out += ' [' + id + ' ' + role + (name ? ' "' + name + '"' : '') + '] ';
      return;
    }
    var heading = /^h[1-6]$/.test(tag);
    var isBlock = heading || block(el);
    if (isBlock && out && !/\\n$/.test(out)) out += '\\n';
    if (heading) out += new Array(Number(tag[1]) + 1).join('#') + ' ';
    for (var c = el.firstChild; c; c = c.nextSibling) walk(c);
    if (isBlock && !/\\n$/.test(out)) out += '\\n';
  }
  if (document.body) walk(document.body);
  // Child frame boxes, in document order — matches the order Page.getFrameTree lists this frame's children, so the
  // caller can line box[i] up with the i-th child frame to offset its coordinates and skip tiny/hidden frames.
  var boxes = [];
  var frameEls = document.querySelectorAll('iframe, frame');
  for (var i = 0; i < frameEls.length; i++){
    var fe = frameEls[i];
    var fr = fe.getBoundingClientRect();
    var fst = fe.ownerDocument.defaultView.getComputedStyle(fe);
    var fvis = !(fst.display === 'none' || fst.visibility === 'hidden' || Number(fst.opacity) === 0) && fr.width > 0 && fr.height > 0;
    // content-box origin in this document's viewport: the frame element's top-left plus its border width
    boxes.push({ x: fr.left + (fe.clientLeft || 0), y: fr.top + (fe.clientTop || 0), w: fr.width, h: fr.height, visible: fvis });
  }
  // Returned BY REFERENCE: the array of elements (so the caller can read each one's backendNodeId), with the plain
  // result riding along as a JSON string property.
  els.data = JSON.stringify({
    text: out.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim(),
    frames: boxes,
    above: above,
    below: below,
    meta: meta,
  });
  return els;
}`

/**
 * Prepare an action on a ref's element, after checking it is still the element the snapshot listed. `want` says how
 * to find it: `by:'node'` (the element is `this`, resolved from its backendNodeId), `by:'index'` (the Nth interactive
 * element, for a ref that was not bound to a node) or `by:'name'` (the only interactive element with that role and
 * name, used to find a ref again after the page changed). The element must still be attached, shown, and have the
 * same role and accessible name as in the snapshot; otherwise nothing is done and `match:false` says what is there now.
 * `mode` is what comes next: 'click'/'hover' scroll it in and report its centre, 'type' focuses it and selects its
 * value (so insertText replaces it), 'scroll' scrolls it into view and reports how far the page moved.
 */
const PREP_FN = `function(mode, R, want){
  ${WALK_HELPERS}
  var el = null, index = want.index || 0;
  if (want.by === 'node') el = this;
  else if (want.by === 'index') el = findNth(want.index);
  else {
    var all = findAll(want.role, want.name);
    if (all.length !== 1) return { found: false, count: all.length };
    el = all[0].el; index = all[0].index;
  }
  if (!el || el.nodeType !== 1) return { found: false, count: 0 };
  if (!el.isConnected) return { found: true, match: false, connected: false };
  var shown = visible(el);
  var role = roleOf(el) || '';
  var name = role ? nameOf(el, role) : '';
  if (!shown || role !== want.role || name !== want.name)
    return { found: true, match: false, connected: true, shown: shown, role: role, name: name };
  var tag = el.tagName.toLowerCase();
  var type = (el.getAttribute('type') || '').toLowerCase();
  if (mode === 'type'){
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    try { el.focus(); } catch (e) {}
    var textField = (tag === 'input' || tag === 'textarea');
    if (textField && typeof el.select === 'function'){ try { el.select(); } catch (e) {} }
    return { found: true, match: true, index: index, tag: tag, type: type, textField: textField, password: type === 'password' };
  }
  if (mode === 'scroll'){
    var before = window.scrollY || window.pageYOffset || 0;
    var doc = document.documentElement;
    var max = Math.max(0, (doc.scrollHeight || document.body.scrollHeight || 0) - window.innerHeight);
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    var after = window.scrollY || window.pageYOffset || 0;
    return { found: true, match: true, index: index, scroll: { target: 'box', before: Math.round(before), after: Math.round(after), max: Math.round(max), atEnd: after >= max - 2 } };
  }
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
  var r = el.getBoundingClientRect();
  return { found: true, match: true, index: index, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, tag: tag, type: type };
}`

/**
 * Describe the element behind a ref (or, with target 0, the focused element) for the autonomy gate: its role, its
 * accessible name, the closest short text around it, and its form's action and submit button. Read-only: it does not
 * scroll, focus or click. Field VALUES are never read (only labels and placeholders), so nothing typed leaves the page.
 * `want` picks the element like PREP_FN does: `by:'node'` (it is `this`) or `by:'name'` (the only element with that
 * role and name), so the gate reads the element an action on that ref would land on.
 */
const DESCRIBE_FN = `function(target, R, want){
  ${WALK_HELPERS}
  var el;
  if (want && want.by === 'node') el = this;
  else if (want && want.by === 'name'){
    var all = findAll(want.role, want.name);
    el = all.length === 1 ? all[0].el : null;
  }
  else el = target > 0 ? findNth(target) : document.activeElement;
  if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return { found: false };
  function txt(s){ return String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 200); }
  function nameOfEl(e){
    var tag = e.tagName.toLowerCase();
    var type = (e.getAttribute('type') || '').toLowerCase();
    var label = e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('alt');
    if (label) return txt(label);
    if (tag === 'input'){
      if (type === 'submit' || type === 'button' || type === 'reset') return txt(e.value);
      return txt(e.getAttribute('placeholder'));
    }
    if (tag === 'textarea' || tag === 'select') return txt(e.getAttribute('placeholder'));
    return txt(e.innerText || e.textContent);
  }
  var out = {
    found: true,
    tag: el.tagName.toLowerCase(),
    type: (el.getAttribute('type') || '').toLowerCase(),
    role: roleOf(el) || '',
    name: nameOfEl(el),
    origin: location.origin,
  };
  var near = '';
  for (var p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++){
    var t = txt(p.innerText);
    if (t){ near = t; break; }
  }
  out.near = near;
  var form = el.form || (el.closest ? el.closest('form') : null);
  if (form){
    var sub = form.querySelector('button[type=submit],input[type=submit],button:not([type])');
    out.form = {
      action: form.getAttribute('action') ? String(form.action) : '',
      method: (form.getAttribute('method') || 'get').toLowerCase(),
      submit: sub ? nameOfEl(sub) : '',
    };
    // The form's non-secret fields (prefilled or typed), so the gate can show who a submit goes to. Never a password
    // or a one-time code; long values are cut.
    var fields = [];
    var els = form.elements || [];
    for (var k = 0; k < els.length && fields.length < 20; k++){
      var f = els[k];
      var ft = (f.getAttribute('type') || '').toLowerCase();
      var ac = (f.getAttribute('autocomplete') || '').toLowerCase();
      if (ft === 'password' || ac.indexOf('one-time-code') >= 0 || ac.indexOf('cc-') === 0) continue;
      if (ft === 'submit' || ft === 'button' || ft === 'reset' || ft === 'image' || ft === 'file') continue;
      var tg = f.tagName.toLowerCase();
      if (tg !== 'input' && tg !== 'textarea' && tg !== 'select') continue;
      var fv = String(f.value || '').slice(0, 100);
      if (!fv) continue;
      fields.push({ name: f.getAttribute('name') || '', label: nameOfEl(f), value: fv });
    }
    if (fields.length) out.form.fields = fields;
  }
  // Page text that may name who a pay or contact goes to when the element names nobody (ADR 0072): read to show and
  // flag a recipient, never to trust one. Closest first; each piece is cut short and the whole is bounded.
  var ctx = [], budget = 12000;
  function put(where, s, cap){
    s = String(s || '').replace(/\\s+/g, ' ').trim().slice(0, Math.min(cap, budget));
    if (!s) return;
    budget -= s.length;
    ctx.push({ where: where, text: s });
  }
  try {
    var region = el.closest ? el.closest('form,dialog,[role=dialog],[role=alertdialog],[aria-modal=true],fieldset,section,article,aside,[role=region]') : null;
    if (region) put('region', region.innerText, 1500);
    var ids = ((el.getAttribute('aria-describedby') || '') + ' ' + (el.getAttribute('aria-labelledby') || '')).split(/\\s+/);
    var desc = [el.getAttribute('aria-label'), el.getAttribute('aria-description'), el.getAttribute('title')];
    for (var d = 0; d < ids.length; d++){
      var de = ids[d] ? document.getElementById(ids[d]) : null;
      if (de) desc.push(de.textContent);
    }
    put('described', desc.join(' '), 800);
    var boxes = document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[role=status],[aria-live],[class*=summary],[class*=confirm],[id*=summary],[id*=confirm]');
    var sum = [];
    for (var b = 0; b < boxes.length && b < 10; b++) if (boxes[b] !== region) sum.push(boxes[b].innerText);
    put('summary', sum.join(' | '), 2000);
    if (document.body) put('page', document.body.innerText, 4000);
    var hid = [];
    function walk(root){
      var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_ELEMENT);
      var n, seen = 0, len = 0;
      while ((n = w.nextNode()) && seen < 5000 && len < 6000){
        seen++;
        if (n.nodeType === 1){
          var tg = n.tagName.toLowerCase();
          var at = [n.getAttribute('title'), n.getAttribute('alt'), n.getAttribute('aria-label'), n.getAttribute('aria-description')];
          if (tg === 'input' && (n.getAttribute('type') || '').toLowerCase() === 'hidden') at.push(n.getAttribute('value'));
          for (var a = 0; a < at.length; a++) if (at[a]){ hid.push(at[a]); len += at[a].length; }
          continue;
        }
        var p = n.parentNode && n.parentNode.tagName ? n.parentNode.tagName.toLowerCase() : '';
        if (n.nodeType === 3 && (p === 'script' || p === 'style' || p === 'template')) continue;
        var v = String(n.nodeValue || '').trim();
        if (v){ hid.push(v); len += v.length; }
      }
    }
    if (document.body) walk(document.body);
    put('hidden', hid.join(' '), 6000);
    var frames = document.querySelectorAll('iframe,frame');
    var ft2 = [];
    for (var q = 0; q < frames.length && q < 5; q++){
      try {
        var fd = frames[q].contentDocument;
        if (fd && fd.body) ft2.push(fd.body.innerText, fd.body.textContent);
      } catch (e) {}
    }
    put('frame', ft2.join(' '), 2000);
  } catch (e) {}
  if (ctx.length) out.context = ctx;
  return out;
}`

/** Scroll the page by about a screen and report how far it moved, for the daemon's scroll note (a ref uses PREP_FN) */
const SCROLL_FN = `function(dir){
  var before = window.scrollY || window.pageYOffset || 0;
  var doc = document.documentElement;
  var max = Math.max(0, (doc.scrollHeight || document.body.scrollHeight || 0) - window.innerHeight);
  window.scrollBy(0, (dir === 'up' ? -1 : 1) * Math.round(window.innerHeight * 0.9));
  var after = window.scrollY || window.pageYOffset || 0;
  return {
    target: 'page',
    before: Math.round(before),
    after: Math.round(after),
    max: Math.round(max),
    atEnd: after >= max - 2,
  };
}`

/**
 * The DATA path. Builds the expression run INSIDE the page's MAIN world (via Runtime.evaluate, awaitPromise) so a skill
 * can call a site's own internal API under the user's live session instead of clicking through the UI — the biggest
 * speed win (click-free reads).
 *
 * Why the page's MAIN world, not an isolated world: an isolated world shares the same origin and cookies, so a fetch
 * from either carries the user's session. But the main world is the site's own `window.fetch` — including any wrapper
 * the site installed (auth-header interceptors, base-URL rewriting, custom headers) — so the request looks exactly like
 * one the page itself would make, which is what reaching an internal API needs. Runtime.evaluate on the default context
 * runs there and needs no Runtime.enable (which sites can notice), matching the rest of this caller.
 *
 * Session: `credentials: 'include'` sends the page's cookies. A RELATIVE url resolves against the current page origin,
 * because `window.fetch` resolves it against the document base URL — nothing to prepend here. Body is read as text and
 * capped (bounded transfer); `truncated` flags a cut. On any failure (network, CORS as the site sees it, abort) the
 * expression returns `{ __fetchError }` instead of throwing, so the caller can surface one clear message.
 */
function fetchExpr(url: string, opts: Record<string, unknown>, cap: number, timeoutMs: number): string {
  return `(async () => {
  const __ctrl = new AbortController();
  const __timer = setTimeout(() => { try { __ctrl.abort(); } catch (e) {} }, ${timeoutMs});
  try {
    const __res = await fetch(${JSON.stringify(url)}, Object.assign(${JSON.stringify(opts)}, { signal: __ctrl.signal }));
    const __headers = {};
    try { __res.headers.forEach((v, k) => { __headers[k] = String(v); }); } catch (e) {}
    let __body = '';
    try { __body = await __res.text(); } catch (e) { __body = ''; }
    let __truncated = false;
    if (typeof __body === 'string' && __body.length > ${cap}) { __body = __body.slice(0, ${cap}); __truncated = true; }
    return {
      ok: !!__res.ok,
      status: __res.status,
      statusText: __res.statusText || '',
      url: __res.url || ${JSON.stringify(url)},
      headers: __headers,
      body: __body,
      truncated: __truncated,
    };
  } catch (e) {
    return { __fetchError: (e && e.message) ? String(e.message) : String(e) };
  } finally {
    clearTimeout(__timer);
  }
})()`
}

/** The shape the in-page fetch expression returns (or an error marker the caller turns into a thrown Error). */
interface InPageFetch {
  ok?: boolean
  status?: number
  statusText?: string
  url?: string
  headers?: Record<string, string>
  body?: string
  truncated?: boolean
  __fetchError?: string
}

/** Keys the daemon's browser_press sends. Each becomes an Input.dispatchKeyEvent down+up */
const KEY_INFO: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
}

/** How many printed pages a PDF holds (counts /Type /Page objects; at least 1). For the human note only */
function countPdfPages(buf: Buffer): number {
  const s = buf.toString('latin1')
  const m = s.match(/\/Type\s*\/Page[^s]/g)
  return m && m.length > 0 ? m.length : 1
}

export class CdpBrowserCaller {
  /** For the daemon's handoff check: the built-in browser is always "connected" (no extension to be offline) */
  readonly status = { connected: true } as const

  private readonly install: ChromiumInstall
  private readonly dataDir: string
  /** The per-caller DOM event name the page hooks fire (see mainHooks) */
  private readonly hookEvent = `dool2-${Math.random().toString(36).slice(2, 10)}`
  /** Download guid → the download (and the tab it belongs to), updated by Browser.downloadProgress */
  private readonly downloads = new Map<string, Download & { tabId?: number }>()
  private readonly lang: () => Lang
  private readonly doLaunch: () => Promise<CdpBrowserLike>
  private browser?: CdpBrowserLike
  private launching?: Promise<CdpBrowserLike>
  private readonly tabs = new Map<number, Tab>()
  /** sessionId → tabId, so a DevTools dialog event is matched to its tab */
  private readonly bySession = new Map<string, number>()
  /** Every attached session (the page's own plus each child frame's) → tabId, so an auto-attach event finds its tab */
  private readonly sessionTab = new Map<string, number>()
  /** tabId → live subscribers of that tab's screencast frames (the desktop mirror; owner-scoped) */
  private readonly screencastSubs = new Map<number, Set<(frame: ScreencastFrame) => void>>()
  /** tabId → throttle state while a screencast runs on that tab (deliver only every everyNth-th frame) */
  private readonly screencastState = new Map<number, { everyNth: number; seen: number }>()
  /** Live subscribers of CDP Network events on Dool2's own tabs (the session recorder; ADR 0046 learn-by-watching) */
  private readonly networkSinks = new Set<(method: string, params: Record<string, unknown>) => void>()
  /** Whether the Network domain should be enabled on each tab (set once a recorder subscribes) so new tabs capture too */
  private networkWanted = false
  private unsubEvents?: () => void
  private nextTabId = 1
  /** tabId → last url of a tab the browser took away when it closed by itself (idle); reopened on its next command */
  private readonly idleClosed = new Map<number, string>()
  /** tabId → a sentence for the next result of a tab that was just opened again */
  private readonly reopenNotes = new Map<number, string>()
  /** tabId → last url of a tab whose page session detached (closed by the page, or the browser closing) */
  private readonly detached = new Map<number, string>()
  private lastTabId?: number

  constructor(opts: CdpBrowserCallerOptions) {
    this.lang = opts.lang ?? (() => 'ko')
    this.dataDir = opts.dataDir
    const platform = opts.platform ?? process.platform
    this.install = opts.install ?? new ChromiumInstall({ dataDir: opts.dataDir, platform })
    this.doLaunch =
      opts.launch ??
      (async () => {
        let executable: string
        try {
          executable = await this.install.ensure(this.lang())
        } catch (err) {
          throw new Error(
            `Dool2's browser is not ready yet: ${(err as Error).message}. It downloads on first use; try again in a moment.`,
          )
        }
        const paths = chromiumPaths(opts.dataDir)
        return launchChromium({
          executable,
          profileDir: paths.profile,
          platform,
          ...(opts.idleMs !== undefined ? { idleMs: opts.idleMs } : {}),
        }) as Promise<CdpBrowserLike>
      })
  }

  /** The browser caller the daemon uses. Same shape as the extension bridge's call */
  async call(cmd: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    // A browser that closed by itself (idle) took its tabs with it; a command for one of them opens it again first
    if (this.browser && !this.browser.running) this.browserGone(this.browser)
    const tabId = typeof args.tabId === 'number' ? args.tabId : Number(args.tabId)
    if (!NO_REOPEN.has(cmd) && this.idleClosed.has(tabId) && !this.tabs.has(tabId))
      await this.reopen(tabId, timeoutMs)
    const acting = ACTING_COMMANDS.has(cmd) ? this.tabs.get(tabId) : undefined
    const before = acting ? await this.beginAction(acting) : undefined
    let r: unknown
    try {
      r = await this.run(cmd, args, timeoutMs)
    } finally {
      // The log is closed even when the command threw, so a later command never reads this one's events
      if (acting && before && !r) acting.log = undefined
    }
    if (acting && before && r && typeof r === 'object') {
      const receipt = await this.endAction(acting, before, r as Record<string, unknown>)
      r = { ...(r as Record<string, unknown>), receipt }
    }
    const notice = this.reopenNotes.get(tabId)
    if (notice !== undefined && r && typeof r === 'object' && cmd !== 'close') {
      this.reopenNotes.delete(tabId)
      return { ...(r as Record<string, unknown>), reopened: notice }
    }
    return r
  }

  private async run(cmd: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    // Any acting command invalidates the target tab's snapshot cache (the DOM or the viewport is about to move), so the
    // next snapshot re-walks. Marked before the action runs: a half-finished action may still have changed the page.
    if (ACTING_COMMANDS.has(cmd)) {
      const tt = this.tabs.get(Number(args.tabId))
      if (tt) tt.snapDirty = true
    }
    switch (cmd) {
      case 'open':
        return this.open(args, timeoutMs)
      case 'tabs':
        return this.listTabs()
      case 'focus':
        // Hidden windows are never brought forward; nothing to do, but the tab still counts as the one in focus
        if (typeof args.tabId === 'number' && (this.tabs.has(args.tabId) || this.idleClosed.has(args.tabId)))
          this.lastTabId = args.tabId
        return {}
      case 'close':
        return this.closeTab(args)
      case 'snapshot':
        return this.snapshot(args, timeoutMs)
      case 'screenshot':
        return this.screenshot(args, timeoutMs)
      case 'navigate':
        return this.navigate(args, timeoutMs)
      case 'back':
        return this.back(args, timeoutMs)
      case 'click':
        return this.click(args, timeoutMs)
      case 'input':
        return this.input(args, timeoutMs)
      case 'type':
        return this.type(args, timeoutMs)
      case 'press':
        return this.press(args, timeoutMs)
      case 'hover':
        return this.hover(args, timeoutMs)
      case 'scroll':
        return this.scroll(args, timeoutMs)
      case 'pdf':
        return this.pdf(args, timeoutMs)
      case 'fetch':
        return this.fetch(args, timeoutMs)
      case 'screencast':
        return this.screencast(args, timeoutMs)
      case 'remote':
        return this.remote(args, timeoutMs)
      case 'describe':
        return this.describe(args, timeoutMs)
      default:
        throw new Error(
          `Dool2's built-in browser cannot "${cmd}" yet. It can so far: ${SUPPORTED.join(', ')}. ` +
            `Vault fill and dropdown options arrive in a later update.`,
        )
    }
  }

  /** Readies and starts the browser, reusing a running one; concurrent calls share one launch */
  private async getBrowser(): Promise<CdpBrowserLike> {
    if (this.browser?.running) return this.browser
    this.browser = undefined
    if (!this.launching) {
      this.launching = (async () => {
        const b = await this.doLaunch()
        this.browser = b
        this.watchEvents(b)
        b.exited?.then(() => this.browserGone(b)).catch(() => {})
        await this.setUpBrowser(b)
        return b
      })()
      this.launching
        .finally(() => {
          this.launching = undefined
        })
        .catch(() => {})
    }
    return this.launching
  }

  /**
   * Browser-wide settings so nothing a page does pops up on the person's screen or waits on a hidden window: new
   * targets are reported (popups get adopted as hidden tabs), downloads go into Dool2's downloads folder with progress
   * events, and permission requests are denied for every site. Best effort: a stub browser may not answer these.
   */
  private async setUpBrowser(b: CdpBrowserLike): Promise<void> {
    if (!b.send) return
    const send = b.send.bind(b)
    const downloadPath = join(this.dataDir, 'downloads')
    await mkdir(downloadPath, { recursive: true }).catch(() => {})
    await send('Target.setDiscoverTargets', { discover: true }).catch(() => {})
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, eventsEnabled: true }).catch(
      () => {},
    )
    await Promise.all(
      DENIED_PERMISSIONS.map((name) =>
        send('Browser.setPermission', { permission: { name }, setting: 'denied' }).catch(() => {}),
      ),
    )
  }

  /** Starts an action's log and remembers how the page looked before it (for the receipt's `changed`/`navigated`) */
  private async beginAction(tab: Tab): Promise<{ url: string; signature: string }> {
    tab.log = { navigated: false, popups: [], downloads: [], adopting: [] }
    return { url: tab.url, signature: await this.pageSignature(tab, 8_000) }
  }

  /** Closes an action's log into its receipt (see ActionReceipt) */
  private async endAction(
    tab: Tab,
    before: { url: string; signature: string },
    result: Record<string, unknown>,
  ): Promise<ActionReceipt> {
    const log = tab.log ?? { navigated: false, popups: [], downloads: [], adopting: [] }
    // A popup the action opened may still be attaching; give it a moment so the receipt can name its tab
    await new Promise((r) => setTimeout(r, 50))
    if (log.adopting.length)
      await Promise.race([Promise.all(log.adopting), new Promise((r) => setTimeout(r, 1_000))])
    tab.log = undefined
    const seen = await this.evalTop<string[]>(tab, SEEN_EXPR, 8_000).catch(() => [] as string[])
    const signature = await this.pageSignature(tab, 8_000)
    const receipt: ActionReceipt = {
      navigated: log.navigated || tab.url !== before.url,
      popups: log.popups,
      changed: signature !== before.signature,
    }
    if (log.dialog) receipt.dialog = log.dialog
    const download = log.downloads.at(-1)
    if (download) receipt.download = { file: download.file, url: download.url, state: download.state }
    if (result.outcome === 'stopped' || result.outcome === 'not-loaded')
      receipt.stopped = String(result.note ?? '')
    if (log.fileChooser) receipt.fileChooser = log.fileChooser
    const permissions = [...new Set((Array.isArray(seen) ? seen : []).filter((k) => k !== 'print'))]
    if (permissions.length) receipt.permissions = permissions
    if (Array.isArray(seen) && seen.includes('print')) {
      const printed = await this.printToFile(tab).catch(() => undefined)
      if (printed) receipt.printed = printed
    }
    return receipt
  }

  /** The page's window.print(), done the quiet way: Page.printToPDF saved into Dool2's prints folder */
  private async printToFile(tab: Tab): Promise<{ file: string; pages: number }> {
    const r = await tab.page.send<{ data?: string }>(
      'Page.printToPDF',
      { printBackground: true, preferCSSPageSize: true },
      60_000,
    )
    const bytes = Buffer.from(r.data ?? '', 'base64')
    const dir = join(this.dataDir, 'prints')
    await mkdir(dir, { recursive: true })
    const host = (() => {
      try {
        return new URL(tab.url).hostname.replace(/[^a-z0-9.-]/gi, '') || 'page'
      } catch {
        return 'page'
      }
    })()
    const file = join(dir, `${host}-${new Date().toISOString().replace(/[:.]/g, '-')}.pdf`)
    await writeFile(file, bytes)
    return { file, pages: countPdfPages(bytes) }
  }

  /** The tab a DevTools session belongs to (its page session or one of its frames' sessions) */
  private tabOfSession(sessionId: string | undefined): Tab | undefined {
    if (!sessionId) return undefined
    const id = this.sessionTab.get(sessionId) ?? this.bySession.get(sessionId)
    return id === undefined ? undefined : this.tabs.get(id)
  }

  /** The top document of a tab navigated (Page.frameNavigated without a parent, or a same-document URL change) */
  private onNavigated(method: string, params: Record<string, unknown>, sessionId: string): void {
    const tab = this.tabOfSession(sessionId)
    if (!tab?.log || this.bySession.get(sessionId) === undefined) return
    if (method === 'Page.frameNavigated') {
      const frame = params.frame as { parentId?: string } | undefined
      if (frame && !frame.parentId) tab.log.navigated = true
    } else if (!tab.topFrameId || params.frameId === tab.topFrameId) tab.log.navigated = true
  }

  /** A file chooser the page opened (intercepted, so nothing showed): remembered, and reported in the receipt */
  private onFileChooser(params: Record<string, unknown>, sessionId: string): void {
    const tab = this.tabOfSession(sessionId)
    if (!tab) return
    const mode = String(params.mode ?? 'selectSingle')
    tab.fileChooser = {
      mode,
      ...(typeof params.backendNodeId === 'number' ? { backendNodeId: params.backendNodeId } : {}),
    }
    if (tab.log) tab.log.fileChooser = { mode }
  }

  /** Browser.downloadWillBegin / downloadProgress: a file going into Dool2's downloads folder */
  private onDownload(method: string, params: Record<string, unknown>): void {
    const guid = String(params.guid ?? '')
    if (!guid) return
    if (method === 'Browser.downloadWillBegin') {
      const frameId = String(params.frameId ?? '')
      let tabId: number | undefined
      for (const [id, t] of this.tabs) if (t.topFrameId === frameId || t.page.targetId === frameId) tabId = id
      tabId ??= this.lastTabId
      const name = String(params.suggestedFilename ?? guid).replace(/[\\/]/g, '_')
      const d: Download & { tabId?: number } = {
        file: join(this.dataDir, 'downloads', name),
        url: String(params.url ?? ''),
        state: 'in progress',
        tabId,
      }
      this.downloads.set(guid, d)
      const tab = tabId === undefined ? undefined : this.tabs.get(tabId)
      tab?.log?.downloads.push(d)
      return
    }
    const d = this.downloads.get(guid)
    if (!d) return
    if (params.state === 'completed') d.state = 'completed'
    else if (params.state === 'canceled') d.state = 'canceled'
  }

  /**
   * A new page target opened by one of Dool2's tabs (window.open, a target=_blank link): adopt it as a tab of its own,
   * moved to the hidden window spot so it never shows, and report it on the opener's current action. Pages Dool2
   * opened itself have no opener and are ignored here.
   */
  private onTargetCreated(params: Record<string, unknown>): void {
    const info = params.targetInfo as
      | { targetId?: string; type?: string; openerId?: string; url?: string }
      | undefined
    if (!info || info.type !== 'page' || !info.openerId || !info.targetId) return
    let openerTabId: number | undefined
    for (const [id, t] of this.tabs) if (t.page.targetId === info.openerId) openerTabId = id
    if (openerTabId === undefined) return
    const opener = this.tabs.get(openerTabId)
    const targetId = info.targetId
    const job = this.adopt(targetId, openerTabId, info.url ?? '')
      .then((tabId) => {
        if (tabId !== undefined)
          opener?.log?.popups.push({ tabId, url: this.tabs.get(tabId)?.url ?? info.url ?? '' })
      })
      .catch(() => {})
    opener?.log?.adopting.push(job)
  }

  private async adopt(targetId: string, openerTabId: number, url: string): Promise<number | undefined> {
    const b = this.browser
    if (!b?.send) return undefined
    const send = b.send.bind(b)
    for (const t of this.tabs.values()) if (t.page.targetId === targetId) return undefined // already a tab
    const { sessionId } = await send<{ sessionId?: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    if (!sessionId) return undefined
    // Keep it hidden: the popup's window goes to the same off-screen spot as every Dool2 page window
    const win = await send<{ windowId?: number }>('Browser.getWindowForTarget', { targetId }).catch(
      () => undefined,
    )
    if (typeof win?.windowId === 'number')
      await send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { ...HIDDEN_WINDOW } }).catch(
        () => {},
      )
    const page = guardPage({
      targetId,
      sessionId,
      send: <T extends Record<string, unknown> = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>,
        timeoutMs?: number,
      ) => send<T>(method, params ?? {}, sessionId, timeoutMs),
      navigate: (u: string) => send('Page.navigate', { url: u }, sessionId),
      evaluate: async () => {
        throw new Error("Dool2's browser does not evaluate in a page's main world")
      },
      close: () => send('Target.closeTarget', { targetId }),
    })
    const tabId = this.nextTabId++
    const tab = await this.setUpTab(page, tabId, false)
    tab.url = url
    tab.openerTabId = openerTabId
    await this.refresh(tab)
    return tabId
  }
  private watchEvents(b: CdpBrowserLike): void {
    this.unsubEvents?.()
    this.unsubEvents = b.onEvent?.((method, params, sessionId) => {
      // Target.attachedToTarget carries the NEW child session in params.sessionId; the envelope sessionId is the
      // parent (which is why attach is handled before the early return — a top-level attach has no envelope session).
      if (method === 'Target.attachedToTarget') {
        this.onAttached(params, sessionId)
        return
      }
      if (method === 'Target.targetCreated') {
        this.onTargetCreated(params)
        return
      }
      if (method === 'Target.detachedFromTarget' && !sessionId) {
        // A page's own session ended: the page closed itself (a popup's window.close()) or crashed
        this.onPageDetached(params)
        return
      }
      if (method === 'Browser.downloadWillBegin' || method === 'Browser.downloadProgress') {
        this.onDownload(method, params)
        return
      }
      if (!sessionId) return
      if (method === 'Page.frameNavigated' || method === 'Page.navigatedWithinDocument')
        this.onNavigated(method, params, sessionId)
      else if (method === 'Page.fileChooserOpened') this.onFileChooser(params, sessionId)
      else if (method === 'Page.javascriptDialogOpening') this.onDialog(params, sessionId)
      else if (method === 'Page.screencastFrame') this.onScreencastFrameEvent(params, sessionId)
      else if (method === 'Target.detachedFromTarget') this.onDetached(params)
      else if (method === 'Network.requestWillBeSent' || method === 'Network.responseReceived')
        this.onNetworkEvent(method, params, sessionId)
    })
  }

  /**
   * A child target attached under one of our tabs (auto-attach, flatten). We only track iframe targets — a cross-origin
   * (OOPIF) child frame lives in its own renderer, so its DOM is only reachable through its own session. Record
   * frameId → child session on the owning tab, remember the session→tab link (so a nested attach finds its tab too), and
   * turn auto-attach on in the child so an OOPIF nested inside this one also attaches. Owner-scoped: an attach whose
   * parent session we do not know (not one of Dool2's tabs) is ignored.
   */
  private onAttached(params: Record<string, unknown>, parentSession?: string): void {
    const info = params.targetInfo as { targetId?: string; type?: string } | undefined
    if (!info || info.type !== 'iframe') return
    const childSession = typeof params.sessionId === 'string' ? params.sessionId : ''
    const frameId = typeof info.targetId === 'string' ? info.targetId : ''
    if (!childSession || !frameId) return
    const tabId = parentSession ? this.sessionTab.get(parentSession) : undefined
    if (tabId === undefined) return
    const tab = this.tabs.get(tabId)
    if (!tab) return
    tab.frameSessions.set(frameId, childSession)
    this.sessionTab.set(childSession, tabId)
    const send = this.sessionSend(childSession)
    send?.(
      'Target.setAutoAttach',
      { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
      10_000,
    ).catch(() => {})
    // Capture a cross-origin frame's own internal API calls too, when a recorder is listening.
    if (this.networkWanted) send?.('Network.enable', {}, 10_000).catch(() => {})
  }

  /** A tab's page session went away without Dool2 closing it: forget the tab so later commands say it is gone */
  private onPageDetached(params: Record<string, unknown>): void {
    const sid = typeof params.sessionId === 'string' ? params.sessionId : ''
    const tabId = sid ? this.bySession.get(sid) : undefined
    if (tabId === undefined) return
    // Every page detaches too when the whole browser closes (its idle close): kept aside so browserGone can still
    // reopen it. If the browser is still running, the page really closed and the tab is gone.
    const tab = this.tabs.get(tabId)
    if (tab) this.detached.set(tabId, tab.url)
    this.tabs.delete(tabId)
    this.bySession.delete(sid)
    for (const [s, t] of this.sessionTab) if (t === tabId) this.sessionTab.delete(s)
    if (this.lastTabId === tabId) this.lastTabId = undefined
    this.screencastState.delete(tabId)
  }

  /** A child target went away: forget its session and any frame it drove, so a stale frame ref resolves to nothing */
  private onDetached(params: Record<string, unknown>): void {
    const childSession = typeof params.sessionId === 'string' ? params.sessionId : ''
    if (!childSession) return
    const tabId = this.sessionTab.get(childSession)
    this.sessionTab.delete(childSession)
    if (tabId === undefined) return
    const tab = this.tabs.get(tabId)
    if (!tab) return
    for (const [frameId, sid] of tab.frameSessions)
      if (sid === childSession) tab.frameSessions.delete(frameId)
  }

  /** Closes a JS dialog by itself so a stray alert/confirm never hangs the page, and remembers it for the next snapshot */
  private onDialog(params: Record<string, unknown>, sessionId: string): void {
    const tabId = this.bySession.get(sessionId)
    const tab = tabId === undefined ? undefined : this.tabs.get(tabId)
    if (!tab) return
    const rawType = String(params.type ?? 'alert')
    const type = (
      ['alert', 'confirm', 'prompt', 'beforeunload'].includes(rawType) ? rawType : 'alert'
    ) as SiteDialog['type']
    const dialog: SiteDialog = {
      type,
      message: String(params.message ?? ''),
      url: String(params.url ?? tab.url),
      ...(typeof params.defaultPrompt === 'string' ? { defaultPrompt: params.defaultPrompt } : {}),
    }
    tab.dialogNotes = [...(tab.dialogNotes ?? []), dialog]
    if (tab.log) tab.log.dialog = dialog
    // Dismiss (cancel) by default — a confirm that proceeds is a decision for the daemon's gate; a leave-page prompt is
    // accepted so navigation is not stuck
    const accept = type === 'beforeunload'
    tab.page.send('Page.handleJavaScriptDialog', { accept }).catch(() => {})
  }

  /**
   * A Page.screencastFrame event. ACK it so Chromium keeps sending (even a frame we throttle away must be ACKed, or
   * the stream stalls), then — every everyNth-th frame — hand the base64 jpeg to this tab's subscribers. Frames are
   * never persisted or logged; they carry the same page pixels a screenshot would.
   */
  private onScreencastFrameEvent(params: Record<string, unknown>, sessionId: string): void {
    const tabId = this.bySession.get(sessionId)
    if (tabId === undefined) return
    const tab = this.tabs.get(tabId)
    const ackId = params.sessionId
    if (tab && typeof ackId === 'number')
      tab.page.send('Page.screencastFrameAck', { sessionId: ackId }).catch(() => {})
    const state = this.screencastState.get(tabId)
    if (!state) return
    state.seen++
    if (state.seen % state.everyNth !== 0) return // throttle: deliver only every everyNth-th frame
    const subs = this.screencastSubs.get(tabId)
    if (!subs || subs.size === 0) return
    const data = typeof params.data === 'string' ? params.data : ''
    if (!data) return
    const frame: ScreencastFrame = { data, mime: 'image/jpeg' }
    for (const cb of subs) {
      try {
        cb(frame)
      } catch {
        // a subscriber error must not break the stream for others
      }
    }
  }

  /**
   * A CDP Network event on one of Dool2's own tabs (page or child-frame session). Forward it to every subscriber (the
   * session recorder). Owner-scoped: an event whose session is not one of Dool2's tabs is ignored, so a recorder only
   * ever sees traffic from tabs Dool2 opened. Nothing is persisted here — the recorder keeps only safe, de-duplicated
   * facts (@dool2/browser recorder.ts), never cookies/tokens or response bodies.
   */
  private onNetworkEvent(method: string, params: Record<string, unknown>, sessionId: string): void {
    if (this.networkSinks.size === 0) return
    if (!this.sessionTab.has(sessionId)) return
    for (const cb of this.networkSinks) {
      try {
        cb(method, params)
      } catch {
        // a sink error must not break the stream for others
      }
    }
  }

  /**
   * Subscribe to CDP Network events on Dool2's own tabs (the learn-by-watching recorder). Returns an unsubscribe.
   * Marks the Network domain as wanted, so tabs opened later enable it too; call {@link enableNetwork} to turn it on
   * for tabs that are already open.
   */
  onNetwork(cb: (method: string, params: Record<string, unknown>) => void): () => void {
    this.networkSinks.add(cb)
    this.networkWanted = true
    return () => {
      this.networkSinks.delete(cb)
      if (this.networkSinks.size === 0) this.networkWanted = false
    }
  }

  /**
   * Turn on the CDP Network domain on every tab that is already open (and mark it wanted for future tabs), so a
   * recorder's subscribers start receiving request/response events. Best-effort: a tab whose session cannot be reached
   * is skipped. Enabling Network is invisible to the page (no UI, no Runtime.enable).
   */
  async enableNetwork(): Promise<void> {
    this.networkWanted = true
    const tasks: Promise<unknown>[] = []
    for (const tab of this.tabs.values()) tasks.push(tab.page.send('Network.enable').catch(() => {}))
    await Promise.all(tasks)
  }

  /**
   * Subscribe to a tab's screencast frames (base64 jpeg). Returns an unsubscribe. Frames arrive only while a
   * screencast is running on that tab — see the `screencast` command. The desktop mirror subscribes here and
   * forwards each frame to the window; nothing is kept on disk.
   */
  onScreencastFrame(tabId: number, cb: (frame: ScreencastFrame) => void): () => void {
    let subs = this.screencastSubs.get(tabId)
    if (!subs) {
      subs = new Set()
      this.screencastSubs.set(tabId, subs)
    }
    subs.add(cb)
    return () => {
      const s = this.screencastSubs.get(tabId)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) this.screencastSubs.delete(tabId)
    }
  }

  /**
   * Live mirror of a tab via Chromium's screencast. `action:'start'` turns on Page.startScreencast (jpeg, a modest
   * quality/size so the DevTools pipe is not flooded) and begins delivering Page.screencastFrame images to this tab's
   * subscribers (onScreencastFrame); `action:'stop'` turns it off. Owner-scoped: this.tab throws for a tab Dool2 did
   * not open, so a screencast is only ever started on Dool2's own hidden tabs. Throttle with everyNthFrame (default 1).
   */
  private async screencast(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ started: true } | { stopped: true }> {
    const tab = this.tab(args)
    const id = Number(args.tabId)
    const action = String(args.action ?? 'start')
    if (action === 'stop') {
      this.screencastState.delete(id)
      await tab.page.send('Page.stopScreencast', {}, timeoutMs ?? 10_000).catch(() => {})
      return { stopped: true }
    }
    if (action !== 'start')
      throw new Error(
        `Dool2's built-in browser screencast action must be "start" or "stop" (got "${action}").`,
      )
    const everyNth =
      Number.isFinite(Number(args.everyNthFrame)) && Number(args.everyNthFrame) >= 1
        ? Math.floor(Number(args.everyNthFrame))
        : 1
    const quality = Number.isFinite(Number(args.quality))
      ? Math.min(100, Math.max(1, Math.floor(Number(args.quality))))
      : 40
    const maxWidth =
      Number.isFinite(Number(args.maxWidth)) && Number(args.maxWidth) > 0
        ? Math.floor(Number(args.maxWidth))
        : 1000
    const maxHeight =
      Number.isFinite(Number(args.maxHeight)) && Number(args.maxHeight) > 0
        ? Math.floor(Number(args.maxHeight))
        : 720
    this.screencastState.set(id, { everyNth, seen: 0 })
    // Page must be enabled to receive screencast frames; open() already enabled it, but re-enable defensively (cheap).
    await tab.page.send('Page.enable', {}, timeoutMs ?? 10_000).catch(() => {})
    await tab.page.send(
      'Page.startScreencast',
      { format: 'jpeg', quality, maxWidth, maxHeight },
      timeoutMs ?? 10_000,
    )
    return { started: true }
  }

  /**
   * A person's input on a tab handed over to them (the remote screen, ADR 0056): the daemon forwards a tap, typed text,
   * a key or a scroll from the phone or the desktop pane. `x`/`y` are ratios (0-1) of the visible part of the tab, the
   * same picture the screencast sends. For scroll, `dy` of +-1 is one screen; a larger value is page pixels. Owner-
   * scoped like every command (this.tab throws for a tab Dool2 did not open). The daemon decides who may send it: only
   * for a tab it handed to the person, and only from a paired device or the desktop window.
   */
  private async remote(args: Record<string, unknown>, timeoutMs?: number): Promise<{ url: string }> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 10_000
    tab.snapDirty = true
    const action = String(args.action ?? '')
    const ratio = (v: unknown): number | undefined => {
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined
    }
    const viewport = async (): Promise<{ w: number; h: number }> => {
      const vp = await this.evalTop<{ w: number; h: number }>(
        tab,
        `({ w: window.innerWidth, h: window.innerHeight })`,
        8_000,
      ).catch(() => ({ w: 0, h: 0 }))
      if (!vp.w || !vp.h) throw new Error('Could not read the tab size to place that input.')
      return vp
    }
    switch (action) {
      case 'tap': {
        const x = ratio(args.x)
        const y = ratio(args.y)
        if (x === undefined || y === undefined) throw new Error('A tap takes x and y from 0 to 1.')
        const vp = await viewport()
        await this.dispatchClick(tab.page, x * vp.w, y * vp.h, t)
        break
      }
      case 'text': {
        const text = String(args.text ?? '').slice(0, 2_000)
        if (text) await tab.page.send('Input.insertText', { text }, t)
        break
      }
      case 'key': {
        const key = String(args.key ?? '')
        if (!KEY_INFO[key] && key.length !== 1) throw new Error(`Unknown key "${key.slice(0, 20)}".`)
        await this.pressKey(tab.page, key, t)
        break
      }
      case 'scroll': {
        const dy = Number(args.dy)
        if (!Number.isFinite(dy) || dy === 0) throw new Error('A scroll takes a dy other than 0.')
        const vp = await viewport()
        const x = (ratio(args.x) ?? 0.5) * vp.w
        const y = (ratio(args.y) ?? 0.5) * vp.h
        const delta = Math.abs(dy) <= 1 ? dy * vp.h * 0.8 : Math.max(-20_000, Math.min(20_000, dy))
        await tab.page.send(
          'Input.dispatchMouseEvent',
          { type: 'mouseWheel', x, y, deltaX: 0, deltaY: delta },
          t,
        )
        break
      }
      default:
        throw new Error(`A remote input is tap, text, key or scroll (got "${action.slice(0, 20)}").`)
    }
    return { url: tab.url }
  }

  /** DevTools commands on a child (cross-origin frame) session, through the same guard as page sends */
  private sessionSend(sessionId: string): SessionSend | undefined {
    const b = this.browser
    if (!b?.send) return undefined
    const send = b.send.bind(b)
    return (method, params, t) => {
      try {
        assertUndetectable(method)
      } catch (err) {
        return Promise.reject(err)
      }
      return send(method, params, sessionId, t)
    }
  }

  private tab(args: Record<string, unknown>): Tab {
    const id = Number(args.tabId)
    const tab = this.tabs.get(id)
    if (!tab) throw new Error(`No tab ${args.tabId} in Dool2's browser (it may have been closed).`)
    return tab
  }

  /**
   * The browser went away under its tabs (it closes itself after 5 idle minutes, or it crashed). Forget every
   * session-bound piece of state, but remember each tab's last url under its tabId, so the next command for that tab
   * opens it again transparently (see reopen) instead of failing on a dead DevTools session. Tab ids are never reused.
   */
  private browserGone(b: CdpBrowserLike): void {
    if (this.browser && this.browser !== b) return // a newer browser is already running
    for (const [id, url] of this.detached) this.idleClosed.set(id, url)
    this.detached.clear()
    for (const [id, tab] of this.tabs) this.idleClosed.set(id, tab.url)
    this.tabs.clear()
    this.bySession.clear()
    this.sessionTab.clear()
    this.screencastState.clear()
    this.unsubEvents?.()
    this.unsubEvents = undefined
    if (this.browser === b) this.browser = undefined
  }

  /** Opens a tab the idle close took away again, under the same tabId, at the url it was on */
  private async reopen(tabId: number, timeoutMs?: number): Promise<void> {
    const url = this.idleClosed.get(tabId) ?? 'about:blank'
    this.idleClosed.delete(tabId)
    const tab = await this.newTab(tabId)
    const load = await this.goTo(tab, url, timeoutMs ?? 30_000)
    this.reopenNotes.set(
      tabId,
      `Dool2's browser had closed after being idle, so this tab was opened again at ${url} (${load.outcome}). ` +
        'Logins are kept; anything typed but not sent, and refs from earlier snapshots, are gone.',
    )
  }

  /** A new page registered as tab `tabId`, with dialogs, frame auto-attach and (when wanted) Network turned on */
  private async newTab(tabId: number, focus = true): Promise<Tab> {
    const browser = await this.getBrowser()
    const page = guardPage(await browser.openPage('about:blank'))
    return this.setUpTab(page, tabId, focus)
  }

  /** Registers a page as tab `tabId` and turns on what Dool2 needs on it (dialogs, frames, hooks, file chooser) */
  private async setUpTab(page: CdpPageLike, tabId: number, focus: boolean): Promise<Tab> {
    // Page is enabled so this caller hears javascript dialogs opening (Runtime stays off — sites can notice Runtime.enable)
    await page.send('Page.enable').catch(() => {})
    // Auto-attach (flatten) so each cross-origin child frame (OOPIF) gets its own session we can walk. Same-process
    // frames need no session — they ride this page session. waitForDebuggerOnStart:false so a frame never pauses.
    await page
      .send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false })
      .catch(() => {})
    // When a recorder is listening, enable the Network domain so this tab's internal API calls reach it (ADR 0046).
    if (this.networkWanted) await page.send('Network.enable').catch(() => {})
    // Nothing pops up: print becomes a PDF and permission requests are noticed (page hooks), and a file chooser is
    // intercepted (reported instead of shown). The hooks also run in the current document (runImmediately).
    await page
      .send('Page.addScriptToEvaluateOnNewDocument', {
        source: mainHooks(this.hookEvent),
        runImmediately: true,
      })
      .catch(() => {})
    await page
      .send('Page.addScriptToEvaluateOnNewDocument', {
        source: isolatedHooks(this.hookEvent),
        worldName: WORLD_NAME,
        runImmediately: true,
      })
      .catch(() => {})
    await page.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {})
    const tab: Tab = { page, url: 'about:blank', title: '', frameSessions: new Map(), worlds: new Map() }
    this.tabs.set(tabId, tab)
    if (page.sessionId) {
      this.bySession.set(page.sessionId, tabId)
      this.sessionTab.set(page.sessionId, tabId)
    }
    if (focus) this.lastTabId = tabId
    return tab
  }

  private async open(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ tabId: number } & LoadResult> {
    const url = String(args.url ?? 'about:blank')
    const tabId = this.nextTabId++
    // `background: true` (a sub-agent's tab, tab-lease.ts) keeps the active tab the person's mirror follows
    const tab = await this.newTab(tabId, args.background !== true)
    tab.url = url
    // A tab that could not load its first page still opens (it shows the error page); the result says why
    const load = await this.goTo(tab, url, timeoutMs ?? 30_000)
    return { tabId, ...load }
  }

  /**
   * Navigates a tab and waits for it (see waitReady). Page.navigate answers with errorText when the navigation fails
   * outright (no such host, refused, offline, bad certificate): that is returned at once instead of waiting out the
   * deadline. `net::ERR_ABORTED` (the page cancelled it, or the address turned into a download) is not a failure.
   */
  private async goTo(tab: Tab, url: string, timeoutMs: number): Promise<LoadResult> {
    const started = Date.now()
    let nav: { errorText?: string; loaderId?: string }
    try {
      nav = await tab.page.send<{ errorText?: string; loaderId?: string }>(
        'Page.navigate',
        { url },
        Math.max(1, timeoutMs),
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // The server never answered within the deadline: the same as a page that did not load
      if (/did not answer within/.test(msg)) {
        await tab.page.send('Page.stopLoading', {}, 8_000).catch(() => {})
        await this.refresh(tab)
        return { url: tab.url, outcome: 'not-loaded', note: notLoadedNote(timeoutMs) }
      }
      await this.refresh(tab)
      return {
        url: tab.url,
        outcome: 'failed',
        errorText: msg,
        note: `The page at ${url} could not be opened: ${msg}.`,
      }
    }
    const errorText = typeof nav.errorText === 'string' ? nav.errorText : ''
    if (errorText && errorText !== 'net::ERR_ABORTED') {
      await this.refresh(tab)
      return {
        url: tab.url,
        outcome: 'failed',
        errorText,
        note: `The page at ${url} could not be opened: ${errorText}. Check the address, or try again if the connection dropped.`,
      }
    }
    const r = await this.waitReady(tab, Math.max(0, timeoutMs - (Date.now() - started)))
    if (errorText)
      r.note = `${r.note} (The page cancelled that navigation or it became a download: ${errorText}.)`
    return r
  }

  /**
   * Waits for the page to have content: readyState complete, or past loading with some body text — not the load
   * event, which busy shops reach only after ~30 s. At the deadline it calls Page.stopLoading (so the page stops
   * pulling in more) and says which of the three it was: loaded, content ready but still loading (stopped), or did not
   * load.
   */
  private async waitReady(tab: Tab, timeoutMs: number): Promise<LoadResult> {
    const started = Date.now()
    const expr = `({ state: document.readyState, text: ((document.body && document.body.innerText) || '').trim().length > 0 })`
    const probe = () =>
      this.evalTop<{ state?: string; text?: boolean }>(tab, expr, 8_000).catch(() => undefined)
    for (;;) {
      const p = await probe()
      if (p && (p.state === 'complete' || (p.state === 'interactive' && p.text))) {
        await this.refresh(tab)
        return { url: tab.url, outcome: 'loaded', note: 'The page loaded.' }
      }
      if (Date.now() - started >= timeoutMs) break
      await new Promise((r) => setTimeout(r, 200))
    }
    await tab.page.send('Page.stopLoading', {}, 8_000).catch(() => {})
    const p = await probe()
    await this.refresh(tab)
    const secs = Math.max(1, Math.round(timeoutMs / 1000))
    if (p?.text)
      return {
        url: tab.url,
        outcome: 'stopped',
        note: `The page's content is there, but it was still loading after ${secs} s, so loading was stopped. Reading it shows what arrived.`,
      }
    return { url: tab.url, outcome: 'not-loaded', note: notLoadedNote(timeoutMs) }
  }

  /** Refreshes a tab's remembered url and title (best effort) */
  private async refresh(tab: Tab): Promise<void> {
    const got = await this.evalTop<{ url: string; title: string }>(
      tab,
      `({ url: location.href, title: document.title })`,
      8_000,
    ).catch(() => undefined)
    if (got) {
      tab.url = got.url || tab.url
      tab.title = got.title || ''
    }
  }

  private async listTabs(): Promise<{
    tabs: { tabId: number; url: string; title: string; active: boolean }[]
  }> {
    const out: { tabId: number; url: string; title: string; active: boolean }[] = []
    for (const [tabId, tab] of this.tabs) {
      await this.refresh(tab)
      out.push({ tabId, url: tab.url, title: tab.title, active: tabId === this.lastTabId })
    }
    // Tabs the idle close took away still count: they open again on their next command
    for (const [tabId, url] of this.idleClosed)
      out.push({ tabId, url, title: '', active: tabId === this.lastTabId })
    return { tabs: out }
  }

  private async closeTab(args: Record<string, unknown>): Promise<Record<string, never>> {
    const id = Number(args.tabId)
    this.idleClosed.delete(id)
    this.reopenNotes.delete(id)
    const tab = this.tabs.get(id)
    if (tab) {
      this.tabs.delete(id)
      if (tab.page.sessionId) this.bySession.delete(tab.page.sessionId)
      for (const [sid, tid] of this.sessionTab) if (tid === id) this.sessionTab.delete(sid)
      if (this.lastTabId === id) this.lastTabId = undefined
      this.screencastState.delete(id)
      this.screencastSubs.delete(id)
      await tab.page.close().catch(() => {})
    }
    return {}
  }

  /**
   * A page snapshot, made fast three ways (fast internals):
   * - `scope` (default `'viewport'`): list only the marks in or intersecting the current viewport, with a one-line
   *   "+N more above/below" note; `'full'` lists the whole document as before. Every interactive element is still
   *   counted for its stable `eN`/`fMeN` whatever the scope, so a ref from any earlier snapshot still clicks.
   * - `mode` (default `'auto'`): in auto, when the page barely changed from the last snapshot (≤ DIFF_THRESHOLD marks)
   *   return a compact diff naming the changed refs instead of the whole list; a big change returns the full list and
   *   says so. `'full'` always lists everything; `'diff'` always returns a diff (both re-walk the page).
   * - cache: when nothing changed since the last snapshot (no acting call and the same cheap page signature) an `auto`
   *   snapshot returns the cached list with the same refs and no DOM walk. The cache is an optimization only — a `full`
   *   snapshot always re-walks, and a diff always re-walks to read the current marks.
   */
  private async snapshot(args: Record<string, unknown>, timeoutMs?: number): Promise<SnapshotResult> {
    const tab = this.tab(args)
    const id = Number(args.tabId)
    const maxChars = Number.isFinite(Number(args.maxChars)) ? Math.max(0, Number(args.maxChars)) : 40_000
    const scope: SnapScope = args.scope === 'full' ? 'full' : 'viewport'
    const mode: SnapMode = args.mode === 'full' || args.mode === 'diff' ? args.mode : 'auto'
    const t = timeoutMs ?? 20_000
    await this.refresh(tab)

    // Cache: only `auto` can skip the walk (a `full` is forced fresh; a `diff` must read the current marks to compare).
    // It needs a clean page (no acting call since the last snapshot), the same scope, and an unchanged cheap signature.
    if (mode === 'auto' && tab.lastSnap && !tab.snapDirty && tab.lastSnap.scope === scope) {
      const sig = await this.pageSignature(tab, t)
      if (sig === tab.lastSnap.signature)
        return this.finishSnapshot(tab, id, tab.lastSnap.text, maxChars, scope, 'full', true)
      // signature moved: fall through and re-walk, reusing this fresh signature for storage
      return this.walkAndReturn(tab, id, maxChars, scope, mode, t, sig)
    }
    return this.walkAndReturn(tab, id, maxChars, scope, mode, t)
  }

  /** Walk the page, store it as the new diff baseline + cache, and return either the full list or a compact diff. */
  private async walkAndReturn(
    tab: Tab,
    id: number,
    maxChars: number,
    scope: SnapScope,
    mode: SnapMode,
    timeoutMs: number,
    knownSignature?: string,
  ): Promise<SnapshotResult> {
    const prev = tab.lastSnap
    const full = await this.walkFrames(tab, maxChars, scope, timeoutMs)
    const marks = parseMarks(full)
    const signature = knownSignature ?? (await this.pageSignature(tab, timeoutMs))
    tab.lastSnap = { text: full, marks, signature, scope }
    tab.snapDirty = false

    // Decide full vs diff. A diff needs a same-scope baseline; auto only diffs when the change is small.
    const canDiff = !!prev && prev.scope === scope
    let outText = full
    let outMode: 'full' | 'diff' = 'full'
    if ((mode === 'diff' || mode === 'auto') && canDiff) {
      const diff = diffMarks(prev!.marks, marks)
      if (mode === 'diff' || diff.count <= DIFF_THRESHOLD) {
        outText = renderDiff(diff, marks, newTextLines(prev?.text ?? '', full))
        outMode = 'diff'
      } else {
        outText = `${full}\n\n(page changed a lot since last snapshot — full list)`
      }
    }
    return this.finishSnapshot(tab, id, outText, maxChars, scope, outMode, false)
  }

  /** Assemble the snapshot result: cap the text, pull in any auto-dismissed dialogs (consumed once), add the shape fields */
  private finishSnapshot(
    tab: Tab,
    id: number,
    outText: string,
    maxChars: number,
    scope: SnapScope,
    mode: 'full' | 'diff',
    cached: boolean,
  ): SnapshotResult {
    const text = outText.slice(0, maxChars)
    const notes = tab.dialogNotes
    tab.dialogNotes = undefined
    return {
      tabId: id,
      url: tab.url,
      title: tab.title,
      text,
      truncated: outText.length > maxChars,
      captcha: false,
      scope,
      mode,
      ...(cached ? { cached: true } : {}),
      ...(notes && notes.length ? { dialogNotes: notes } : {}),
    }
  }

  /**
   * A cheap page signature for the no-change cache: the url, the element count and a hash of the visible text (the top
   * document's and each same-origin frame's innerText), read in one small isolated-world eval (no DOM walk, no
   * Runtime.enable). The text hash is what catches a change that adds no element: a price, a stock count, "payment
   * complete" replacing a spinner's text. Equal signature + no acting call since ⇒ nothing worth re-walking. A probe that
   * fails returns a value that never matches, so the cache simply turns off rather than ever returning something stale.
   */
  private async pageSignature(tab: Tab, timeoutMs: number): Promise<string> {
    const got = await this.evalTop<{ u: string; n: number; h: string }>(
      tab,
      SIGNATURE_EXPR,
      Math.min(timeoutMs, 8_000),
    ).catch(() => undefined)
    if (!got) return `?${Date.now()}-${Math.random()}`
    return `${got.u}#${got.n}#${got.h}`
  }

  /**
   * Walk the top document and each child frame, stitch the texts together, and (re)build the tab's frame map so a later
   * click/type can resolve a frame-qualified ref (`fMeN`). The top document keeps the plain `eN` refs and its text comes
   * first unchanged; each kept child frame follows under a `[frame fM url]` line with its `fMeN` refs. Same-process
   * frames are walked on the page session; a cross-origin (OOPIF) frame is walked on its own auto-attached session. A
   * frame whose owner box is hidden or smaller than MIN_FRAME_PX (and its subtree) is skipped, as is a frame we cannot
   * reach (e.g. an OOPIF whose session has not attached yet) — the top document is always returned. When the page has no
   * frames this reduces to exactly the old single top-document walk.
   *
   * `scope` is passed straight through to each frame's walk: `'viewport'` lists only the marks in view and reports how
   * many sit above/below (appended here as a one-line note per frame), `'full'` lists everything. The eN counting is the
   * same either way, so refs are stable across scopes.
   */
  private async walkFrames(tab: Tab, maxChars: number, scope: SnapScope, timeoutMs: number): Promise<string> {
    const pageSend: SessionSend = (method, params, t) => tab.page.send(method, params, t)
    let ordered: WalkFrame[]
    try {
      const { frameTree } = await tab.page.send<{ frameTree: FrameTreeNode }>(
        'Page.getFrameTree',
        {},
        timeoutMs,
      )
      ordered = flattenFrames(frameTree, { maxFrames: MAX_FRAMES, maxDepth: MAX_FRAME_DEPTH })
    } catch {
      ordered = []
    }
    const frames = new Map<string, FrameLoc>()
    const refs = new Map<string, RefBinding>()
    const walkedBoxes = new Map<number, FrameBox[]>() // ordinal → its child frame boxes (for offset + skip)
    const skipped = new Set<number>()
    const parts: string[] = []

    for (const f of ordered) {
      const prefix = f.ordinal === 0 ? '' : `f${f.ordinal}`
      let send = pageSend
      let offsetX = 0
      let offsetY = 0
      let childSession: string | undefined

      if (f.parentOrdinal !== null) {
        // A child frame whose parent was itself skipped or unreachable is skipped too (parents come first in DFS order)
        if (skipped.has(f.parentOrdinal) || !walkedBoxes.has(f.parentOrdinal)) {
          skipped.add(f.ordinal)
          continue
        }
        const box = walkedBoxes.get(f.parentOrdinal)?.[f.childIndex]
        if (!box || !box.visible || box.w < MIN_FRAME_PX || box.h < MIN_FRAME_PX) {
          skipped.add(f.ordinal)
          continue
        }
        const parentLoc = f.parentOrdinal === 0 ? undefined : frames.get(`f${f.parentOrdinal}`)
        offsetX = (parentLoc?.offsetX ?? 0) + box.x
        offsetY = (parentLoc?.offsetY ?? 0) + box.y
        childSession = tab.frameSessions.get(f.frameId)
        if (childSession) {
          const childSend = this.sessionSend(childSession)
          if (!childSend) {
            // No way to reach a cross-origin frame without the browser-level send; skip it (top doc still returned)
            skipped.add(f.ordinal)
            continue
          }
          send = childSend
        }
      }

      let walk: FrameWalk | undefined
      try {
        walk = await this.walkFrame(
          send,
          f.frameId,
          [maxChars, SNAP_ROLE_WORDS, prefix, scope],
          timeoutMs,
          tab.worlds,
        )
      } catch {
        skipped.add(f.ordinal)
        continue
      }
      // Bind every counted ref of this frame to its element and the frame's current document
      const loaderId = childSession
        ? await this.loaderOf(send, f.frameId, timeoutMs).catch(() => undefined)
        : f.loaderId
      walk.meta.forEach(([role, name], i) => {
        refs.set(`${prefix}e${i + 1}`, {
          index: i + 1,
          role,
          name,
          frameId: f.frameId,
          loaderId,
          backendNodeId: walk?.nodes.get(i),
        })
      })
      walkedBoxes.set(f.ordinal, walk?.frames ?? [])
      if (f.ordinal !== 0)
        frames.set(prefix, { frameId: f.frameId, sessionId: childSession, offsetX, offsetY })
      const note = moreNote(scope, walk?.above ?? 0, walk?.below ?? 0)
      const body = (walk?.text ?? '').trim()
      if (f.ordinal === 0) parts.push(body + note)
      else if (body) parts.push(`[frame ${prefix}]\n${body}${note}`)
    }

    tab.frames = frames
    tab.refs = refs
    return parts.filter((p) => p.length > 0).join('\n\n')
  }

  /**
   * Runs the snapshot walk in one frame and binds its elements: the walk returns its elements by reference, one
   * Runtime.getProperties reads their objectIds (and the plain result riding along as JSON), and DOM.describeNode turns
   * up to MAX_BOUND_REFS of them (in-view first) into backendNodeIds. All remote objects are released afterwards.
   */
  private async walkFrame(
    send: SessionSend,
    frameId: string,
    args: unknown[],
    timeoutMs: number,
    worlds: Map<string, number>,
  ): Promise<FrameWalk> {
    const group = `dool2-walk-${frameId}`
    const objectId = await this.evalFrameRef(send, frameId, FRAME_WALK_FN, args, timeoutMs, worlds, group)
    try {
      const { result } = await send<{
        result?: { name: string; value?: { objectId?: string; value?: unknown } }[]
      }>('Runtime.getProperties', { objectId, ownProperties: true }, timeoutMs)
      const props = result ?? []
      const raw = props.find((p) => p.name === 'data')?.value?.value
      const data = JSON.parse(typeof raw === 'string' ? raw : '{}') as {
        text?: string
        frames?: FrameBox[]
        above?: number
        below?: number
        meta?: [string, string, number][]
      }
      const meta = data.meta ?? []
      const elementIds = new Map<number, string>()
      for (const p of props) {
        const i = Number(p.name)
        if (Number.isInteger(i) && i >= 0 && p.value?.objectId) elementIds.set(i, p.value.objectId)
      }
      // In-view (listed) elements first, so the ones the reader sees are always bound
      const order = [...elementIds.keys()].sort((a, b) => (meta[b]?.[2] ?? 0) - (meta[a]?.[2] ?? 0) || a - b)
      const nodes = new Map<number, number>()
      await Promise.all(
        order.slice(0, MAX_BOUND_REFS).map(async (i) => {
          const d = await send<{ node?: { backendNodeId?: number } }>(
            'DOM.describeNode',
            { objectId: elementIds.get(i) },
            timeoutMs,
          ).catch(() => undefined)
          if (typeof d?.node?.backendNodeId === 'number') nodes.set(i, d.node.backendNodeId)
        }),
      )
      return {
        text: data.text ?? '',
        frames: data.frames ?? [],
        above: data.above ?? 0,
        below: data.below ?? 0,
        meta: meta.map(([role, name]) => [String(role), String(name)] as [string, string]),
        nodes,
      }
    } finally {
      send('Runtime.releaseObjectGroup', { objectGroup: group }, timeoutMs).catch(() => {})
    }
  }

  /** The loaderId of a frame's current document, as the session that drives the frame sees it */
  private async loaderOf(send: SessionSend, frameId: string, timeoutMs: number): Promise<string | undefined> {
    const { frameTree } = await send<{ frameTree: FrameTreeNode }>('Page.getFrameTree', {}, timeoutMs)
    const find = (n: FrameTreeNode | undefined): string | undefined => {
      if (!n) return undefined
      if (n.frame.id === frameId) return n.frame.loaderId
      for (const c of n.childFrames ?? []) {
        const hit = find(c)
        if (hit) return hit
      }
      return undefined
    }
    return find(frameTree)
  }

  /**
   * Finds the element a ref was bound to at the last snapshot and prepares the action on it (PREP_FN), checking it is
   * still that element first (see RefBinding). Same document: the bound node (by backendNodeId, or by index when it was
   * not bound) must be attached, shown and have the same role and name. Otherwise — the document changed, or the element
   * was removed, hidden or renamed — the ref is looked for by role and name, at most twice, and used only when exactly
   * one element matches; the result then carries a `note` saying so. Ambiguous or gone: throws saying what changed.
   */
  private async locate(
    tab: Tab,
    ref: string,
    mode: 'click' | 'hover' | 'type' | 'scroll',
    timeoutMs: number,
  ): Promise<{ loc: Awaited<ReturnType<CdpBrowserCaller['resolveRef']>>; prep: PrepResult; note?: string }> {
    const loc = await this.resolveRef(tab, ref, timeoutMs)
    const b = tab.refs?.get(ref)
    if (!b)
      throw new Error(
        `${ref} is not a ref from the last snapshot of this tab; take a snapshot and use a ref from it.`,
      )
    const want = { role: b.role, name: b.name }
    const prepWith = (w: Record<string, unknown>) =>
      this.evalFrame<PrepResult>(
        loc.send,
        loc.frameId,
        PREP_FN,
        [mode, SNAP_ROLE_WORDS, { ...want, ...w }],
        timeoutMs,
        tab.worlds,
      )
    const loaderNow = await this.loaderOf(loc.send, loc.frameId, timeoutMs).catch(() => undefined)
    let why: string
    if (b.loaderId && loaderNow && loaderNow !== b.loaderId) {
      why = 'the page moved to a new document'
    } else {
      const prep =
        b.backendNodeId !== undefined
          ? await this.callOnNode<PrepResult>(
              loc.send,
              loc.frameId,
              b.backendNodeId,
              PREP_FN,
              [mode, SNAP_ROLE_WORDS, { ...want, by: 'node' }],
              timeoutMs,
              tab.worlds,
            )
          : await prepWith({ by: 'index', index: b.index }).catch(() => undefined)
      if (prep?.found && prep.match) return { loc, prep }
      why = mismatchWhy(prep)
    }
    const label = refLabel(ref, b)
    let count = 0
    for (let attempt = 1; attempt <= 2; attempt++) {
      const prep = await prepWith({ by: 'name' }).catch(() => undefined)
      if (prep?.found && prep.match) {
        // Re-bound to the element found now (by index until the next snapshot binds it to its node again)
        b.index = prep.index ?? b.index
        b.backendNodeId = undefined
        if (loaderNow) b.loaderId = loaderNow
        return {
          loc,
          prep,
          note: `The page changed since the last snapshot (${why}); ${label} was found again by its role and name.`,
        }
      }
      count = prep?.count ?? 0
      if (count > 1) break
      if (attempt < 2) await new Promise((r) => setTimeout(r, 250))
    }
    if (count > 1)
      throw new Error(
        `${label} cannot be told apart any more: the page changed since the last snapshot (${why}) and ${count} ` +
          `elements now have that role and name. Nothing was done; take a new snapshot to get current refs.`,
      )
    throw new Error(
      `${label} is not on the page any more: the page changed since the last snapshot (${why}) and no element has ` +
        `that role and name now. Nothing was done; take a new snapshot to get current refs.`,
    )
  }

  /**
   * Runs a function with a bound node as `this`: DOM.resolveNode turns the backendNodeId into an object in Dool2's
   * isolated world (never the main world). Undefined when the node no longer exists in the renderer.
   */
  private async callOnNode<T>(
    send: SessionSend,
    frameId: string,
    backendNodeId: number,
    functionDeclaration: string,
    args: unknown[],
    timeoutMs: number,
    worlds: Map<string, number>,
  ): Promise<T | undefined> {
    const resolve = async (ctx: number) =>
      send<{ object?: { objectId?: string } }>(
        'DOM.resolveNode',
        { backendNodeId, executionContextId: ctx, objectGroup: 'dool2-act' },
        timeoutMs,
      )
    let resolved: { object?: { objectId?: string } } | undefined
    try {
      resolved = await resolve(await this.worldContext(send, frameId, timeoutMs, worlds))
    } catch (err) {
      if (!lostContext(err)) return undefined
      worlds.delete(frameId)
      resolved = await resolve(await this.worldContext(send, frameId, timeoutMs, worlds)).catch(
        () => undefined,
      )
    }
    const objectId = resolved?.object?.objectId
    if (!objectId) return undefined
    try {
      const r = await send<{ result?: { value?: T }; exceptionDetails?: unknown }>(
        'Runtime.callFunctionOn',
        {
          functionDeclaration,
          objectId,
          arguments: args.map((value) => ({ value })),
          returnByValue: true,
          awaitPromise: true,
        },
        timeoutMs,
      )
      return r.exceptionDetails ? undefined : r.result?.value
    } finally {
      send('Runtime.releaseObjectGroup', { objectGroup: 'dool2-act' }, timeoutMs).catch(() => {})
    }
  }

  private async screenshot(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ data: string; mime: string; url: string; title: string }> {
    const tab = this.tab(args)
    await this.refresh(tab)
    const r = await tab.page.send<{ data: string }>(
      'Page.captureScreenshot',
      { format: 'jpeg', quality: 50 },
      timeoutMs ?? 20_000,
    )
    return { data: r.data ?? '', mime: 'image/jpeg', url: tab.url, title: tab.title }
  }

  private async navigate(args: Record<string, unknown>, timeoutMs?: number): Promise<LoadResult> {
    const tab = this.tab(args)
    return this.goTo(tab, String(args.url ?? 'about:blank'), timeoutMs ?? 30_000)
  }

  /** One step back in the tab's history (a real history navigation, so it is waited for like any other) */
  private async back(args: Record<string, unknown>, timeoutMs?: number): Promise<LoadResult> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 15_000
    const h = await tab.page
      .send<{ currentIndex?: number; entries?: { id: number; url?: string }[] }>(
        'Page.getNavigationHistory',
        {},
        8_000,
      )
      .catch(() => undefined)
    const i = h?.currentIndex ?? -1
    const prev = i > 0 ? h?.entries?.[i - 1] : undefined
    if (!prev) {
      await this.refresh(tab)
      return {
        url: tab.url,
        outcome: 'loaded',
        note: 'There is no earlier page in this tab; it stayed where it was.',
      }
    }
    await tab.page.send('Page.navigateToHistoryEntry', { entryId: prev.id }, t)
    return this.waitReady(tab, t)
  }

  private async click(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ url?: string; delivered?: boolean }> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 20_000
    // A spot on the last screenshot (0-1000 across the visible part), for icons/canvases with no ref
    if (args.at && typeof args.at === 'object') {
      const at = args.at as { x?: unknown; y?: unknown }
      const px = Number(at.x)
      const py = Number(at.y)
      if (!(px >= 0 && px <= 1000 && py >= 0 && py <= 1000))
        throw new Error('click at takes x and y from 0 to 1000 across the visible part of the tab.')
      const vp = await this.evalTop<{ w: number; h: number }>(
        tab,
        `({ w: window.innerWidth, h: window.innerHeight })`,
        8_000,
      ).catch(() => ({ w: 0, h: 0 }))
      if (!vp.w || !vp.h) throw new Error('Could not read the tab size to place that point click.')
      await this.waitFirstFrame(tab)
      await this.dispatchClick(tab.page, (px / 1000) * vp.w, (py / 1000) * vp.h, t)
      await this.settle(tab)
      return { url: tab.url }
    }
    const ref = String(args.ref ?? '')
    const { loc, prep, note } = await this.locate(tab, ref, 'click', t)
    if (typeof prep.x !== 'number' || typeof prep.y !== 'number')
      throw new Error(`Could not read where ${ref} is on the page; nothing was clicked. Take a new snapshot.`)
    const delivered = (prep.w ?? 0) > 0 && (prep.h ?? 0) > 0
    // The frame-relative centre becomes a top-level click point by adding the frame's viewport offset (0 for the top
    // document); the mouse event is always dispatched on the page session, which routes to whichever frame is hit.
    await this.waitFirstFrame(tab)
    await this.dispatchClick(tab.page, prep.x + loc.offsetX, prep.y + loc.offsetY, t)
    await this.settle(tab)
    return { url: tab.url, ...(delivered ? {} : { delivered: false }), ...(note ? { note } : {}) }
  }

  /**
   * Describe the element a ref points at, or the focused element when no ref is given, for the autonomy gate (role,
   * accessible name, nearby text, form action and submit name). Read-only. A ref that is gone returns `{ found: false }`
   * rather than throwing, so the gate can fall back to what it already knows.
   */
  private async describe(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 10_000
    const ref = typeof args.ref === 'string' ? args.ref : ''
    if (!ref) {
      const frameId = await this.topFrameId(tab, t)
      const send: SessionSend = (m, pp, tt) => tab.page.send(m, pp, tt)
      return (
        (await this.evalFrame<Record<string, unknown>>(
          send,
          frameId,
          DESCRIBE_FN,
          [0, SNAP_ROLE_WORDS, null],
          t,
          tab.worlds,
        )) ?? { found: false }
      )
    }
    // The element an action on this ref would land on (see locate): the bound node while it still has the ref's role,
    // else the only element that now has the ref's role and name. Nothing found: `{ found: false }`
    const b = tab.refs?.get(ref)
    if (!b) return { found: false }
    const loc = await this.resolveRef(tab, ref, t)
    const loaderNow = await this.loaderOf(loc.send, loc.frameId, t).catch(() => undefined)
    const sameDoc = !(b.loaderId && loaderNow && loaderNow !== b.loaderId)
    if (b.backendNodeId !== undefined && sameDoc) {
      const r = await this.callOnNode<Record<string, unknown>>(
        loc.send,
        loc.frameId,
        b.backendNodeId,
        DESCRIBE_FN,
        [0, SNAP_ROLE_WORDS, { by: 'node' }],
        t,
        tab.worlds,
      ).catch(() => undefined)
      if (r?.found && r.role === b.role) return r
    }
    const r = await this.evalFrame<Record<string, unknown>>(
      loc.send,
      loc.frameId,
      DESCRIBE_FN,
      [0, SNAP_ROLE_WORDS, { by: 'name', role: b.role, name: b.name }],
      t,
      tab.worlds,
    ).catch(() => undefined)
    return r ?? { found: false }
  }

  /** Point input the daemon sends for point clicks and image-keypad taps: raw CSS pixels on the tab */
  private async input(args: Record<string, unknown>, timeoutMs?: number): Promise<{ url?: string }> {
    const tab = this.tab(args)
    const action = String(args.action ?? 'tap')
    if (action !== 'tap') throw new Error(`Dool2's built-in browser input supports "tap" (got "${action}").`)
    const x = Number(args.x)
    const y = Number(args.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('input tap needs x and y in pixels.')
    await this.waitFirstFrame(tab)
    await this.dispatchClick(tab.page, x, y, timeoutMs ?? 20_000)
    await this.settle(tab)
    return { url: tab.url }
  }

  private async type(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ url?: string; note?: string }> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 20_000
    const ref = String(args.ref ?? '')
    // The type prep runs in the ref's frame and focuses the field there (works for a same-process or a cross-origin
    // frame); Input.insertText is then dispatched on the page session and lands in whatever frame now holds focus.
    const { note } = await this.locate(tab, ref, 'type', t)
    // The value is inserted into the focused element; it is never read back, logged or put into an error here
    const text = String(args.text ?? '')
    if (text) await tab.page.send('Input.insertText', { text }, t)
    if (args.submit) await this.pressKey(tab.page, 'Enter', t)
    await this.settle(tab)
    return { url: tab.url, ...(note ? { note } : {}) }
  }

  private async press(args: Record<string, unknown>, timeoutMs?: number): Promise<{ url?: string }> {
    const tab = this.tab(args)
    await this.pressKey(tab.page, String(args.key ?? ''), timeoutMs ?? 20_000)
    await this.settle(tab)
    return { url: tab.url }
  }

  private async hover(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ url?: string; note?: string }> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 20_000
    const ref = String(args.ref ?? '')
    const { loc, prep, note } = await this.locate(tab, ref, 'hover', t)
    if (typeof prep.x !== 'number' || typeof prep.y !== 'number')
      throw new Error(`Could not read where ${ref} is on the page; take a new snapshot.`)
    await this.waitFirstFrame(tab)
    await tab.page.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: prep.x + loc.offsetX, y: prep.y + loc.offsetY, button: 'none', buttons: 0 },
      t,
    )
    return { url: tab.url, ...(note ? { note } : {}) }
  }

  private async scroll(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{
    url?: string
    scroll: { target: string; before: number; after: number; max: number; atEnd: boolean }
    note?: string
  }> {
    const tab = this.tab(args)
    const t = timeoutMs ?? 15_000
    const dir = args.direction === 'up' ? 'up' : 'down'
    // A ref scrolls that element into view inside its own frame; no ref scrolls the top document's window.
    if (typeof args.ref === 'string' && args.ref.length > 0) {
      const { prep, note } = await this.locate(tab, args.ref, 'scroll', t)
      const scroll = prep.scroll ?? { target: 'box', before: 0, after: 0, max: 0, atEnd: false }
      return { url: tab.url, scroll, ...(note ? { note } : {}) }
    }
    const r = await this.evalFrame<{
      target: string
      before: number
      after: number
      max: number
      atEnd: boolean
    }>((m, p, tt) => tab.page.send(m, p, tt), await this.topFrameId(tab, t), SCROLL_FN, [dir], t, tab.worlds)
    return { url: tab.url, scroll: r }
  }

  /** The top document's frameId (for a page-level walk/scroll that has no frame ref) */
  private async topFrameId(tab: Tab, timeoutMs: number): Promise<string> {
    if (tab.topFrameId) return tab.topFrameId
    const { frameTree } = await tab.page.send<{ frameTree: FrameTreeNode }>(
      'Page.getFrameTree',
      {},
      timeoutMs,
    )
    const id = frameTree?.frame?.id
    if (id) tab.topFrameId = id
    return id
  }

  /** Evaluates an expression in Dool2's isolated world of the tab's top document (never the page's main world) */
  private async evalTop<T>(tab: Tab, expression: string, timeoutMs: number): Promise<T> {
    const frameId = await this.topFrameId(tab, timeoutMs)
    return this.evalFrame<T>(
      (m, p, t) => tab.page.send(m, p, t),
      frameId,
      `function(){ return (${expression}); }`,
      [],
      timeoutMs,
      tab.worlds,
    )
  }

  /**
   * Resolve a ref to the frame it lives in: the session that drives that frame, its DevTools frameId, the absolute
   * offset of its viewport on the top page, and the element index for findNth. A plain `eN` ref resolves to the top
   * document (offset 0). A frame-qualified `fMeN` ref is looked up in the tab's last-snapshot frame map; if the frame is
   * gone (or its cross-origin session is unreachable) it errors cleanly asking for a fresh read.
   */
  private async resolveRef(
    tab: Tab,
    ref: string,
    timeoutMs: number,
  ): Promise<{ send: SessionSend; frameId: string; index: number; offsetX: number; offsetY: number }> {
    const p = parseRef(ref)
    if (!p)
      throw new Error(`"${ref}" is not a page ref (eN or fMeN) from the last snapshot; read the page first.`)
    if (!p.prefix) {
      return {
        send: (m, pp, t) => tab.page.send(m, pp, t),
        frameId: await this.topFrameId(tab, timeoutMs),
        index: p.index,
        offsetX: 0,
        offsetY: 0,
      }
    }
    const fl = tab.frames?.get(p.prefix)
    if (!fl)
      throw new Error(
        `Frame ref ${ref} is not from the last snapshot (the frame may be gone); read the page again (browser_read).`,
      )
    const childSend = fl.sessionId ? this.sessionSend(fl.sessionId) : undefined
    if (fl.sessionId && !childSend)
      throw new Error(
        `Frame ref ${ref} needs its cross-origin session, which is unavailable; read the page again.`,
      )
    const send: SessionSend = childSend ?? ((m, pp, t) => tab.page.send(m, pp, t))
    return { send, frameId: fl.frameId, index: p.index, offsetX: fl.offsetX, offsetY: fl.offsetY }
  }

  private async pdf(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ data: string; pages: number }> {
    const tab = this.tab(args)
    // Page.printToPDF needs no visible print dialog (cleaner than the extension's print-window dance). ref/only are
    // accepted but not used to clip yet — the whole page is printed
    const r = await tab.page.send<{ data?: string }>(
      'Page.printToPDF',
      { printBackground: true, preferCSSPageSize: true },
      timeoutMs ?? 60_000,
    )
    const data = r.data ?? ''
    return { data, pages: countPdfPages(Buffer.from(data, 'base64')) }
  }

  /**
   * The DATA path: run `window.fetch(url, {...})` inside the tab's page under the user's live session, so a skill can
   * hit a site's own internal API instead of clicking through the UI. Only works on a tab Dool2 opened (same ownership
   * rule as the other commands — `this.tab` throws for an unknown tab).
   *
   * The request runs in the page's MAIN world (see fetchExpr) with `credentials: 'include'`, so the page's cookies and
   * any site fetch wrapper apply, and a relative url resolves against the current page origin. Returns
   * `{ ok, status, statusText, url, headers, body, truncated }` with `body` as text, plus a `json` convenience when the
   * response's content-type is JSON and the (un-truncated) body parses. Body is capped at args.maxBytes (default 2 MB)
   * and the fetch is aborted after args.timeoutMs (default 30 s).
   *
   * Security: this runs AS THE USER on their own session — that is the point (their own accounts). It only calls the
   * same-site/able API the page itself could call, and sends nothing to anywhere external. The body is returned
   * verbatim (nothing redacted here). IMPORTANT: the daemon MUST pass this body through the vault's `maskSecretsInText`
   * (@dool2/vault) before the brain sees it, the same as any other page read — this caller never hands raw page bytes
   * to the model directly.
   */
  private async fetch(args: Record<string, unknown>, timeoutMs?: number): Promise<InPageFetch> {
    const tab = this.tab(args)
    const url = String(args.url ?? '')
    if (!url) throw new Error('browser fetch needs a url (absolute, or relative to the current page).')
    const cap =
      Number.isFinite(Number(args.maxBytes)) && Number(args.maxBytes) > 0
        ? Math.floor(Number(args.maxBytes))
        : DEFAULT_FETCH_CAP
    const fetchTimeout =
      Number.isFinite(Number(args.timeoutMs)) && Number(args.timeoutMs) > 0
        ? Math.floor(Number(args.timeoutMs))
        : (timeoutMs ?? DEFAULT_FETCH_TIMEOUT)

    // Build the fetch init: method/headers/body are optional; credentials is always 'include' so the session rides along
    const opts: Record<string, unknown> = { credentials: 'include' }
    if (typeof args.method === 'string' && args.method) opts.method = args.method
    if (args.headers && typeof args.headers === 'object') opts.headers = args.headers
    if (typeof args.body === 'string') opts.body = args.body

    // Wait a little past the in-page AbortController so the abort returns a clean error before the pipe call times out
    const r = await this.evalInPage<InPageFetch>(
      tab.page,
      fetchExpr(url, opts, cap, fetchTimeout),
      fetchTimeout + 5_000,
    )
    if (!r || typeof r !== 'object') throw new Error('browser fetch returned nothing from the page.')
    if (r.__fetchError) throw new Error(`browser fetch failed in the page: ${r.__fetchError}`)

    // Defensive re-cap: the in-page code already capped, but never trust a body longer than the cap over the wire
    let body = typeof r.body === 'string' ? r.body : ''
    let truncated = r.truncated === true
    if (body.length > cap) {
      body = body.slice(0, cap)
      truncated = true
    }
    const status = typeof r.status === 'number' ? r.status : 0
    const ok = typeof r.ok === 'boolean' ? r.ok : status >= 200 && status < 300
    const headers = r.headers && typeof r.headers === 'object' ? r.headers : {}
    const contentType = String(headers['content-type'] ?? headers['Content-Type'] ?? '')

    const out: {
      ok: boolean
      status: number
      statusText: string
      url: string
      headers: Record<string, string>
      body: string
      truncated: boolean
      json?: unknown
    } = {
      ok,
      status,
      statusText: typeof r.statusText === 'string' ? r.statusText : '',
      url: typeof r.url === 'string' && r.url ? r.url : url,
      headers,
      body,
      truncated,
    }
    // JSON convenience: only when the server said JSON and the body was not cut (a cut body would not parse)
    if (!truncated && /\bjson\b/i.test(contentType)) {
      try {
        out.json = JSON.parse(body)
      } catch {
        // leave json unset; the caller still has the raw text in body
      }
    }
    return out
  }

  /**
   * Pointer input reaches a document only once it has drawn a frame: before that the browser has nothing to hit-test
   * against and drops the mouse event without an error, so a click right after a page loaded could silently do nothing
   * (seen on a slow machine). Once per top document: a document that already reports its first paint goes ahead at
   * once; one that does not yet waits two animation frames (the first frame is then drawn). A tab that draws no frames
   * (hidden) gives up after a second and the click goes ahead as before.
   */
  private async waitFirstFrame(tab: Tab): Promise<void> {
    const frameId = await this.topFrameId(tab, 8_000).catch(() => undefined)
    const loader = frameId
      ? await this.loaderOf((m, p, t) => tab.page.send(m, p, t), frameId, 8_000).catch(() => undefined)
      : undefined
    if (loader && tab.paintedLoader === loader) return
    const drawn = await this.evalTop<boolean>(
      tab,
      `performance.getEntriesByType('paint').length > 0 || new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`,
      1_000,
    ).catch(() => false)
    if (drawn && loader) tab.paintedLoader = loader
  }

  /** mouseMoved → mousePressed → mouseReleased (left), the way a real click lands */
  private async dispatchClick(page: CdpPageLike, x: number, y: number, timeoutMs: number): Promise<void> {
    await page.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x, y, button: 'none', buttons: 0 },
      timeoutMs,
    )
    await page.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 },
      timeoutMs,
    )
    await page.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 },
      timeoutMs,
    )
  }

  /** A key down+up. Named keys (Enter, Tab, arrows…) carry their virtual key code; a single character is sent as text */
  private async pressKey(page: CdpPageLike, name: string, timeoutMs: number): Promise<void> {
    const info = KEY_INFO[name]
    if (info) {
      await page.send(
        'Input.dispatchKeyEvent',
        {
          type: 'keyDown',
          key: info.key,
          code: info.code,
          windowsVirtualKeyCode: info.keyCode,
          nativeVirtualKeyCode: info.keyCode,
          ...(info.text ? { text: info.text } : {}),
        },
        timeoutMs,
      )
      await page.send(
        'Input.dispatchKeyEvent',
        { type: 'keyUp', key: info.key, code: info.code, windowsVirtualKeyCode: info.keyCode },
        timeoutMs,
      )
      return
    }
    if (name.length === 1) {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, text: name }, timeoutMs)
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name }, timeoutMs)
      return
    }
    throw new Error(`Dool2's built-in browser does not know the key "${name}".`)
  }

  /** After an action: let the page settle a moment, then re-read its url/title (navigation shows up here) */
  private async settle(tab: Tab): Promise<void> {
    await new Promise((r) => setTimeout(r, 150))
    await this.refresh(tab)
  }

  /**
   * Runs a function in Dool2's isolated world (WORLD_NAME) of one frame (identified by frameId) on a given session, and
   * returns its value. The world's execution context is kept per frame in `worlds` and reused until the frame navigates
   * (then DevTools no longer finds the context and a new world is made), so a tab does not pile up a new world per call. For the top document the session is the page's own; for a cross-origin child frame it is that frame's
   * auto-attached session — in both cases Page.createIsolatedWorld + Runtime.callFunctionOn run against the right
   * renderer. Keeps the Runtime domain off the page (sites can notice Runtime.enable); createIsolatedWorld needs no
   * Page.enable. The snapshot walk and every ref resolver (click/type/hover/scroll) go through here, so the counting
   * that assigns a ref and the counting that finds it stay identical within each frame.
   */
  private async evalFrame<T>(
    send: SessionSend,
    frameId: string,
    functionDeclaration: string,
    args: unknown[],
    timeoutMs: number,
    worlds?: Map<string, number>,
  ): Promise<T> {
    const r = await this.callInWorld<{
      result?: { value?: T }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>(send, frameId, timeoutMs, worlds, (executionContextId) => ({
      functionDeclaration,
      executionContextId,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    }))
    if (r.exceptionDetails)
      throw new Error(
        r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'snapshot failed',
      )
    return r.result?.value as T
  }

  /** Like {@link evalFrame}, but returns the result by reference (its objectId, in `objectGroup`) */
  private async evalFrameRef(
    send: SessionSend,
    frameId: string,
    functionDeclaration: string,
    args: unknown[],
    timeoutMs: number,
    worlds: Map<string, number>,
    objectGroup: string,
  ): Promise<string> {
    const r = await this.callInWorld<{
      result?: { objectId?: string }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>(send, frameId, timeoutMs, worlds, (executionContextId) => ({
      functionDeclaration,
      executionContextId,
      arguments: args.map((value) => ({ value })),
      returnByValue: false,
      awaitPromise: true,
      objectGroup,
    }))
    if (r.exceptionDetails || !r.result?.objectId)
      throw new Error(
        r.exceptionDetails?.exception?.description ?? r.exceptionDetails?.text ?? 'snapshot failed',
      )
    return r.result.objectId
  }

  /** Runtime.callFunctionOn in Dool2's world of a frame, making the world again once if the cached one went away */
  private async callInWorld<R extends Record<string, unknown>>(
    send: SessionSend,
    frameId: string,
    timeoutMs: number,
    worlds: Map<string, number> | undefined,
    params: (executionContextId: number) => Record<string, unknown>,
  ): Promise<R> {
    const cached = worlds?.get(frameId)
    if (cached !== undefined) {
      try {
        return await send<R>('Runtime.callFunctionOn', params(cached), timeoutMs)
      } catch (err) {
        // The frame navigated since: its world went with the old document. Make a new one below
        if (!lostContext(err)) throw err
        worlds?.delete(frameId)
      }
    }
    const ctx = await this.worldContext(send, frameId, timeoutMs, worlds)
    return send<R>('Runtime.callFunctionOn', params(ctx), timeoutMs)
  }

  /** The execution context of Dool2's isolated world in a frame: the cached one, or a newly made one */
  private async worldContext(
    send: SessionSend,
    frameId: string,
    timeoutMs: number,
    worlds?: Map<string, number>,
  ): Promise<number> {
    const cached = worlds?.get(frameId)
    if (cached !== undefined) return cached
    const { executionContextId } = await send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId, worldName: WORLD_NAME },
      timeoutMs,
    )
    worlds?.set(frameId, executionContextId)
    return executionContextId
  }

  /**
   * Runs an expression in the page's MAIN world and returns its value. Unlike {@link evalFrame} (isolated world, for
   * the snapshot/ref DOM walks), this uses Runtime.evaluate on the default context so the data-path fetch is the site's
   * own `window.fetch` under its session. Runtime.evaluate needs no Runtime.enable (which sites can notice), so this
   * keeps the same low profile as the rest of the caller. awaitPromise resolves the async fetch IIFE before returning.
   */
  private async evalInPage<T>(page: CdpPageLike, expression: string, timeoutMs: number): Promise<T> {
    const r = await page.send<{
      result?: { value?: T }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs)
    if (r.exceptionDetails)
      throw new Error(
        r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'page fetch failed',
      )
    return r.result?.value as T
  }

  /** Closes the browser (daemon shutdown). Downloaded build and profile stay */
  async closeBrowser(): Promise<void> {
    this.idleClosed.clear()
    this.detached.clear()
    this.reopenNotes.clear()
    this.tabs.clear()
    this.bySession.clear()
    this.sessionTab.clear()
    this.screencastState.clear()
    this.screencastSubs.clear()
    this.networkSinks.clear()
    this.networkWanted = false
    this.unsubEvents?.()
    this.unsubEvents = undefined
    const b = this.browser
    this.browser = undefined
    if (b) await b.close().catch(() => {})
  }
}
