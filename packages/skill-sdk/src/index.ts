/**
 * @dool2/skill-sdk
 *
 * The skill system core: parse SKILL.md frontmatter and resolve which site
 * skills to auto-inject into a turn by the active tab URL and by Korean-first
 * keywords. Pure and dependency-free; no network and no filesystem here. The
 * optional directory loader lives behind the `./loader` entry point.
 */

export type {
  BlockPoint,
  DataPath,
  EnginePreference,
  RaisedTier,
  RiskEffect,
  RiskPoint,
  RiskSubject,
  SkillBlock,
  SkillData,
  SkillFunction,
  SkillRecipe,
  SkillRisk,
  SkillSource,
  TierLike,
} from './extras.js'
export {
  FUNCTION_NAME,
  MAX_FUNCTION_SOURCE,
  parseSkillBlock,
  parseSkillData,
  parseSkillFunction,
  parseSkillRecipe,
  parseSkillRisk,
  raiseTier,
  requestLikeness,
  SKILL_SOURCES,
  sourceRank,
  TIER_ORDER,
} from './extras.js'
export type {
  AutoInject,
  LoginFieldHint,
  LoginHints,
  ParsedSkill,
  SkillFrontmatter,
  SkillStatus,
} from './frontmatter.js'
export { parseSkillMarkdown, parseYaml } from './frontmatter.js'
export { buildSkillsPrelude, KIT_SOURCE, type PreludeSkill, skillCallSyntax } from './prelude.js'
export type {
  MatchReason,
  ResolveInput,
  ResolveOptions,
  ScoredSkill,
  SkillMeta,
} from './resolve.js'
export { DRAFT_FACTOR, keywordMatchScore, resolveSkills, tokenize, urlMatchScore } from './resolve.js'
export { globSpecificity, matchUrlGlob } from './url-glob.js'
