// @dool2/agentd — the v2 runnable daemon. It wires the engine turn loop (@dool2/engine runTurn) to a brain
// (@dool2/brains, DI), the real hidden browser (@dool2/page-bridge over @dool2/browser), a masked vault
// (@dool2/vault), the autonomy gate (@dool2/core decide, inside the engine) and phone-signed approvals
// (@dool2/approvals), behind a small local HTTP API (http.ts) and a CLI (cli.ts).
export {
  Agentd,
  type AgentdEvent,
  type AgentdOptions,
  type ApprovalCard,
  type ApproveDraftResult,
  type ApproveResult,
  type BackgroundTask,
  type CapUpdateResult,
  envelopeHash,
  type FullAutoConsent,
  type RegisterDeviceResult,
  type Reviewer,
  type ReviewInput,
  type ReviewVerdict,
  type SendOptions,
  type SendResult,
  type SetCapResult,
  type SetLevelResult,
  type SignedCapUpdate,
  type Stopper,
  type StopSummary,
} from './agentd.js'
export {
  type BrainChoice,
  type BrainConfig,
  type BrainProvider,
  brainConfigFromEnv,
  type ChooseBrainDeps,
  chooseBrain,
  DEFAULT_PI_MODEL,
  demoBrain,
} from './brain-config.js'
export {
  BRAIN_ORDER,
  type BrainOption,
  type BrainState,
  brainFor,
  type DetectDeps,
  detectBrains,
  pickBrain,
  SwitchableBrain,
} from './brain-options.js'
export { type BuildBridgesOptions, type BuiltBridges, buildHostBridges } from './bridges.js'
export { type ConnectionsOptions, connectionsProvider } from './connections.js'
export {
  type DeviceChangeEnvelope,
  type DeviceChangeProof,
  deviceKeyHash,
  newDeviceChangeEnvelope,
  signDeviceChange,
  verifyDeviceChange,
} from './device-change.js'
export {
  type AuditEntry,
  checkRecoveryCode,
  type ForgetResult,
  hashRecoveryCode,
  type LocalPresence,
  newRecoveryCode,
  normalizeRecoveryCode,
} from './forget-phone.js'
export {
  HandoffBusyError,
  type HandoffCaller,
  type HandoffChange,
  HandoffController,
  type HandoffEnd,
  type HandoffFrame,
  type HandoffSource,
  type HandoffView,
  type HandoffWhy,
  parseRemoteInput,
  type RemoteInput,
  type RemoteInputResult,
  type TabOwner,
} from './handoff.js'
export { type HttpServerOptions, type RunningHttpServer, startHttpServer } from './http.js'
export {
  keywordsFromMessage,
  LearnController,
  type LearnDeps,
  type LearnSnapshot,
  type LocalDraft,
  LocalDraftStore,
  type RecorderSink,
  recordingHasContent,
} from './learn.js'
export { LegacyPhoneLink, type LegacyPhoneLinkOptions } from './legacy-phone.js'
export { MerchantMemory, normalizeMerchant } from './merchants.js'
export {
  CHECK_EVERY_MS,
  DEFAULT_PACK_BASE,
  FIRST_CHECK_MS,
  type PackChannel,
  type PackCheck,
  type PackState,
  PackUpdater,
  type PackUpdaterOptions,
  packFeedUrl,
  packOptionsFromEnv,
} from './pack-update.js'
export {
  InMemoryLifeStore,
  LifeActionError,
  type LifeStore,
  PhoneLife,
  type PhoneLifeOptions,
  rruleToSchedule,
  scheduleToRRule,
} from './phone-life.js'
export { MAX_RECIPES, RecipeBook, type RecipeBookOptions, type RecipeSaved } from './recipes.js'
export { type RelayBridge, type RelayBridgeOptions, startRelayBridge } from './relay-bridge.js'
export {
  checkPrompt,
  type Freq,
  type HiddenRunner,
  hasReport,
  hiddenRunner,
  InMemoryRoutineStore,
  NO_REPORT,
  nextOccurrence,
  type ProactiveNote,
  type ProactiveOptions,
  ProactiveRunner,
  parseRRule,
  type Routine,
  type RoutineStore,
  type RRule,
  routinePrompt,
} from './routines.js'
export {
  currentSkills,
  openSkillLibrary,
  type SkillDirs,
  type SkillProvider,
  skillDirs,
  skillRoots,
} from './skills.js'
export {
  type CapPeriod,
  effectiveCapKrw,
  periodStart,
  type SpendingCap,
  SpendLedger,
} from './spending.js'
export {
  DaemonStore,
  fileVaultKeyProvider,
  type OpenStoreOptions,
  openDaemonStore,
  type StoredPhone,
  type VaultKeyProvider,
} from './store.js'
export {
  DEFAULT_AGENT_WINDOW_MS,
  DEFAULT_UNLOCK_TTL_MS,
  defaultVaultItems,
  InMemoryVault,
  type InMemoryVaultOptions,
  type LoginRequester,
  makeVaultBridge,
  type UnlockOptions,
  type VaultBridgeDeps,
  type VaultFillEvent,
} from './vault.js'
export { PersistentVault } from './vault-store.js'
