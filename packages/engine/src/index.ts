// @dool2/engine
//
// The v2 turn loop (the integration spine): classify/engine/prompt/scripted-brain, which compose a brain, the few
// tools, the code hand, the skill resolver, the vault summaries, and the autonomy gate into one runnable turn.
// The loop is shaped by hooks (ADR 0049); everything is injected.
export type { CacheRecord, MissCause } from './cache.js'
export { CacheTracker, hitRate, prefixHash } from './cache.js'
export type {
  ActionClassifier,
  ClassifyContext,
  RefinedAction,
  SafeWritePolicy,
  TargetFacts,
} from './classify.js'
export { defaultClassify } from './classify.js'
export type { CompactionInfo, ContextOptions } from './context.js'
export {
  clearedNote,
  clearToolOutputs,
  contextHooks,
  estimateTokens,
  SUMMARY_INSTRUCTIONS,
} from './context.js'
export { effectOf, isSubmitKey, maxTier, parseAmountKrw } from './effects.js'
export type {
  EngineOptions,
  ProgressPhase,
  RecipeEvent,
  StatusItem,
  TranscriptItem,
  TurnRequest,
  TurnResult,
} from './engine.js'
export {
  agentReportBlock,
  defaultIsSequentialTool,
  Engine,
  runBatch,
  runTurn,
  steeringNote,
} from './engine.js'
export type { FinishCheckOptions, FinishVerdict, TaskContract } from './finish-check.js'
export {
  ASK_REASONS,
  finishCheckHooks,
  MAX_CONTINUES,
  makeContract,
  numbersIn,
  remainingNote,
  STUCK_LADDER,
  unsourcedNumbers,
} from './finish-check.js'
export type {
  BeforeToolCallResult,
  FinishContext,
  FinishDecision,
  LoopContext,
  LoopHooks,
  Message,
  RoundSettings,
} from './hooks.js'
export { composeHooks } from './hooks.js'
export type {
  MemoryEntry,
  MemoryKind,
  MemoryRetriever,
  MemoryStore,
  MemoryToolContext,
  MemoryWrite,
  WriteCheck,
} from './memory.js'
export {
  checkMemoryWrite,
  InMemoryMemoryStore,
  isoDay,
  keywordRetriever,
  MEMORY_KINDS,
  memoryBlock,
  memoryLine,
  memoryTokens,
  mergeEntry,
  parseWhen,
  relevantMemory,
  runMemoryTool,
  saidByPerson,
  sameName,
} from './memory.js'
export type { ModelProfile, ModelRole } from './models.js'
export { DEFAULT_PROFILE, MODEL_PROFILES, modelForRole, profileFor, SIDE_ROLES } from './models.js'
export type { AssembledPrompt, AssembleOptions, EngineSkill, InjectedSkill, PromptContext } from './prompt.js'
export {
  assembleSystemPrompt,
  BASE_PROMPT,
  MAX_RECIPES_OFFERED,
  RECIPE_MIN_LIKE,
  recipeLikeness,
} from './prompt.js'
export {
  type RecipientInput,
  type RecipientReading,
  readRecipient,
  recipientIdentifiers,
  type TypedValue,
} from './recipient.js'
export { RunController } from './run-controller.js'
export { scriptedBrain } from './scripted-brain.js'
export type { SideJobOptions, SideJobRequest, SideJobs } from './side-jobs.js'
export { createSideJobs, parseJsonObject } from './side-jobs.js'
export { skillExtrasSection, skillPrelude, withSkillRisk } from './skill-hand.js'
export type { SubRunResult, TabRequest, TaskHost, TaskKind, TaskSpec, TaskTab } from './subagents.js'
export {
  exploreRestriction,
  formatSubResult,
  fromAgentTag,
  MAX_SUMMARY,
  parseTaskArgs,
  siteKey,
  subAgentBrief,
  TaskSlots,
} from './subagents.js'
export type {
  ApprovalOutcome,
  CodeRun,
  CodeRunTarget,
  GateDecisionLog,
  ToolRuntime,
  ToolRuntimeOptions,
} from './tool-runtime.js'
export { createToolRuntime, GateStopError } from './tool-runtime.js'
