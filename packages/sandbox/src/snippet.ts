// A small, conservative scan of a model-written snippet, enough to run it as the body of an async function (so
// top-level `await` and `return` work) while keeping the session scope: names declared at the top level persist,
// and a final bare expression comes back as the value. It is not a parser. It tracks strings, comments, template
// literals, regular expressions and bracket depth; anything it is unsure about it leaves alone (a name it cannot
// see is simply not kept, a last statement it cannot split is simply not returned).

/** A significant token: its text, where it starts and ends, the bracket depth it sits at, and a newline before it. */
interface Token {
  text: string
  start: number
  end: number
  depth: number
  newlineBefore: boolean
  kind: 'word' | 'punct' | 'literal'
}

const WORD_START = /[A-Za-z_$\u0080-￿]/
const WORD_CHAR = /[A-Za-z0-9_$\u0080-￿]/
/** Keywords after which a `/` starts a regular expression, not a division. */
const REGEX_AFTER_WORD = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'await',
  'yield',
])

function tokenize(code: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let depth = 0
  let newline = false
  // Each open `${` of a template literal remembers the depth it was opened at, so its `}` resumes the template.
  const templates: number[] = []
  const prev = (): Token | undefined => tokens[tokens.length - 1]
  const push = (text: string, start: number, kind: Token['kind'], at = depth): void => {
    tokens.push({ text, start, end: start + text.length, depth: at, newlineBefore: newline, kind })
    newline = false
  }

  /** Scan a template literal body from `i` (just past a backtick or a closing `}`) to its end or its next `${`. */
  const templateBody = (start: number): void => {
    while (i < code.length) {
      const c = code[i]
      if (c === '\\') {
        i += 2
      } else if (c === '`') {
        i++
        push(code.slice(start, i), start, 'literal')
        return
      } else if (c === '$' && code[i + 1] === '{') {
        i += 2
        push(code.slice(start, i), start, 'literal')
        templates.push(depth)
        depth++
        return
      } else {
        i++
      }
    }
    push(code.slice(start), start, 'literal')
  }

  while (i < code.length) {
    const c = code[i] as string
    if (c === '\n' || c === '\r' || c === ' ' || c === ' ') {
      newline = true
      i++
    } else if (/\s/.test(c)) {
      i++
    } else if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++
    } else if (c === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2)
      const stop = close < 0 ? code.length : close + 2
      if (code.slice(i, stop).includes('\n')) newline = true
      i = stop
    } else if (c === '"' || c === "'") {
      const start = i++
      while (i < code.length && code[i] !== c && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1
      i++
      push(code.slice(start, i), start, 'literal')
    } else if (c === '`') {
      const start = i++
      templateBody(start)
    } else if (c === '}' && templates.length > 0 && templates[templates.length - 1] === depth - 1) {
      templates.pop()
      depth--
      const start = i++
      templateBody(start)
    } else if (c === '/' && startsRegex(prev())) {
      const start = i++
      let inClass = false
      while (i < code.length && code[i] !== '\n') {
        const r = code[i]
        if (r === '\\') i++
        else if (r === '[') inClass = true
        else if (r === ']') inClass = false
        else if (r === '/' && !inClass) break
        i++
      }
      i++
      while (i < code.length && WORD_CHAR.test(code[i] as string)) i++
      push(code.slice(start, i), start, 'literal')
    } else if (WORD_START.test(c) || /[0-9]/.test(c)) {
      const start = i
      while (i < code.length && (WORD_CHAR.test(code[i] as string) || (code[i] === '.' && /[0-9]/.test(c))))
        i++
      push(code.slice(start, i), start, /[0-9]/.test(c) ? 'literal' : 'word')
    } else if (c === '{' || c === '(' || c === '[') {
      push(c, i++, 'punct')
      depth++
    } else if (c === '}' || c === ')' || c === ']') {
      depth = Math.max(0, depth - 1)
      push(c, i++, 'punct')
    } else {
      push(c, i++, 'punct')
    }
  }
  return tokens
}

function startsRegex(prev: Token | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'literal') return false
  if (prev.kind === 'word') return REGEX_AFTER_WORD.has(prev.text)
  return prev.text !== ')' && prev.text !== ']' && prev.text !== '}'
}

function isIdent(t: Token | undefined): t is Token & { kind: 'word' } {
  return t !== undefined && t.kind === 'word' && !/^[0-9]/.test(t.text)
}

/**
 * Names declared at the top level of the snippet: `let`/`const`/`var` (with plain object and array destructuring),
 * `function` and `class`. Only depth-0 declarations count; a block's own declarations stay in the block.
 */
export function topLevelNames(code: string): string[] {
  const tokens = tokenize(code)
  const names = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token
    if (t.depth !== 0 || t.kind !== 'word') continue
    const before = tokens[i - 1]
    if (before && before.text === '.') continue
    if (t.text === 'function' || t.text === 'class') {
      let j = i + 1
      if (tokens[j]?.text === '*') j++
      const name = tokens[j]
      // A function or class in expression position (`x = function f() {}`) declares nothing here.
      const head = before?.text === 'async' ? i - 1 : i
      if (isIdent(name) && statementStart(tokens, head)) {
        names.add(name.text)
      }
      continue
    }
    if (t.text !== 'let' && t.text !== 'const' && t.text !== 'var') continue
    if (!statementStart(tokens, i)) continue
    i = declarators(tokens, i + 1, names)
  }
  return [...names]
}

/** Whether `tokens[i]` begins a top-level statement (after `;`, `}`, the start, or a line break that ends a line). */
function statementStart(tokens: Token[], i: number): boolean {
  const t = tokens[i] as Token
  const prev = tokens[i - 1]
  if (!prev || prev.text === ';' || prev.text === '}') return true
  return t.newlineBefore && !continuesLine(t, prev)
}

/** Read the declarators of one `let`/`const`/`var` from token `i`; return the index of the last token consumed. */
function declarators(tokens: Token[], i: number, names: Set<string>): number {
  for (;;) {
    const t = tokens[i]
    if (!t) return i
    if (isIdent(t)) {
      names.add(t.text)
      i++
    } else if (t.text === '{' || t.text === '[') {
      i = pattern(tokens, i, names)
    } else {
      return i - 1
    }
    // Skip an initializer up to the next declarator (`,`) or the end of the statement.
    let depth = 0
    for (;;) {
      const n = tokens[i]
      if (!n) return i
      if (depth === 0 && n.text === ';') return i
      if (depth === 0 && n.text === ',') {
        i++
        break
      }
      // A newline at the statement's depth ends it unless the line clearly continues the expression.
      if (depth === 0 && n.newlineBefore && n.text !== '=' && !continuesLine(n, tokens[i - 1])) return i - 1
      if (n.text === '{' || n.text === '(' || n.text === '[') depth++
      else if (n.text === '}' || n.text === ')' || n.text === ']') {
        if (depth === 0) return i - 1
        depth--
      }
      i++
    }
  }
}

/** Collect the bound names of a destructuring pattern starting at `tokens[i]` (`{` or `[`); return the index after it. */
function pattern(tokens: Token[], i: number, names: Set<string>): number {
  const open = tokens[i] as Token
  const isObject = open.text === '{'
  i++
  for (;;) {
    let t = tokens[i]
    if (!t) return i
    if (t.text === '}' || t.text === ']') return i + 1
    if (t.text === ',') {
      i++
      continue
    }
    if (t.text === '.' && tokens[i + 1]?.text === '.' && tokens[i + 2]?.text === '.') {
      i += 3
      t = tokens[i]
      if (!t) return i
    }
    if (isObject) {
      // `key`, `key = default`, `key: target`, `[computed]: target`, `'str': target`.
      if (t.text === '[') {
        i = skipBalanced(tokens, i)
      } else {
        i++
      }
      if (tokens[i]?.text === ':') {
        i++
        const target = tokens[i]
        if (target && (target.text === '{' || target.text === '[')) i = pattern(tokens, i, names)
        else if (isIdent(target)) {
          names.add(target.text)
          i++
        }
      } else if (isIdent(t)) {
        names.add(t.text)
      }
    } else if (t.text === '{' || t.text === '[') {
      i = pattern(tokens, i, names)
    } else if (isIdent(t)) {
      names.add(t.text)
      i++
    } else {
      i++
    }
    // Skip a default value up to the next element of this pattern.
    if (tokens[i]?.text === '=') {
      i++
      while (tokens[i] && tokens[i]?.text !== ',' && tokens[i]?.text !== '}' && tokens[i]?.text !== ']') {
        const n = tokens[i] as Token
        i = n.text === '{' || n.text === '(' || n.text === '[' ? skipBalanced(tokens, i) : i + 1
      }
    }
  }
}

/** From an opening bracket at `tokens[i]`, return the index just past its matching close. */
function skipBalanced(tokens: Token[], i: number): number {
  let depth = 0
  for (; i < tokens.length; i++) {
    const t = tokens[i] as Token
    if (t.text === '{' || t.text === '(' || t.text === '[') depth++
    else if (t.text === '}' || t.text === ')' || t.text === ']') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return i
}

/** Tokens that, starting a new line, keep the previous line's expression going (`a\n.b`, `a\n? b : c`). */
const CONTINUES = new Set([
  '.',
  '?',
  ':',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '<',
  '>',
  '=',
  ',',
  '(',
  '[',
  '`',
])

function continuesLine(t: Token, prev: Token | undefined): boolean {
  if (t.kind === 'punct' && CONTINUES.has(t.text)) return true
  if (t.kind === 'literal' && t.text.startsWith('`')) return true
  if (t.kind === 'word' && (t.text === 'in' || t.text === 'instanceof' || t.text === 'of')) return true
  // A line ending in an operator or opener also continues (`a +\n b`).
  return (
    prev !== undefined &&
    prev.kind === 'punct' &&
    prev.text !== ')' &&
    prev.text !== ']' &&
    prev.text !== '}' &&
    prev.text !== ';'
  )
}

/** Words that start a statement, never an expression worth returning. */
const STATEMENT_WORDS = new Set([
  'let',
  'const',
  'var',
  'function',
  'class',
  'if',
  'for',
  'while',
  'do',
  'switch',
  'try',
  'return',
  'throw',
  'break',
  'continue',
  'import',
  'export',
  'debugger',
  'with',
])

/**
 * Ways to rewrite the snippet so its last top-level statement, when it is an expression, is returned: each candidate
 * puts `return (` in front of a possible start of that statement. Later starts come first. The caller compiles each
 * and keeps the first that parses; none parsing means there is no final expression to return.
 */
export function lastExpressionCandidates(code: string, max = 3): string[] {
  const tokens = tokenize(code)
  let end = tokens.length
  while (end > 0 && tokens[end - 1]?.text === ';' && tokens[end - 1]?.depth === 0) end--
  if (end === 0) return []
  const last = tokens[end - 1] as Token
  const starts: number[] = []
  for (let i = end - 1; i >= 0 && starts.length < max; i--) {
    const t = tokens[i] as Token
    if (t.depth !== 0) continue
    const prev = tokens[i - 1]
    const atStart =
      !prev || (prev.depth === 0 && prev.text === ';') || (t.newlineBefore && !continuesLine(t, prev))
    if (!atStart) continue
    // Only plain expression starts: no statements, blocks, labels or arrows whose body would be lost.
    if (t.kind === 'word' && STATEMENT_WORDS.has(t.text)) continue
    if (t.text === 'async' && tokens[i + 1]?.text === 'function') continue
    if (t.kind === 'punct' && '{;})]'.includes(t.text)) continue
    if (isIdent(t) && tokens[i + 1]?.text === ':' && tokens[i + 1]?.depth === 0) continue
    starts.push(i)
  }
  return starts.map((i) => {
    const at = (tokens[i] as Token).start
    return `${code.slice(0, at)}return (${code.slice(at, last.end)}\n)${code.slice(last.end)}`
  })
}
