import { describe, expect, it } from 'vitest'
import { lastExpressionCandidates, topLevelNames } from './snippet.js'

describe('topLevelNames', () => {
  it('finds top-level declarations, including destructuring and several declarators', () => {
    const code = [
      'const a = 1, b = [2, 3]',
      'let { c, d: e, f = g(1, 2), ...rest } = obj',
      'var [h, , [i], ...j] = list',
      'async function k() {}',
      'class L {}',
    ].join('\n')
    expect(topLevelNames(code).sort()).toEqual(['L', 'a', 'b', 'c', 'e', 'f', 'h', 'i', 'j', 'k', 'rest'])
  })

  it('skips names in blocks, strings, comments, templates, regexes and function expressions', () => {
    const code = [
      'if (x) { const inner = 1 }',
      'const s = "let fake = 1" // const alsoFake = 2',
      '/* var hidden = 3 */',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the snippet under test holds a template literal
      'const t = `${(() => { let deep = 1; return deep })()} let no = 1`',
      'const r = /let x = 1\\//g.test(s)',
      'const fn = function named() {}',
      'x = async function other() {}',
      'obj.let = 1',
    ].join('\n')
    expect(topLevelNames(code).sort()).toEqual(['fn', 'r', 's', 't'])
  })
})

describe('lastExpressionCandidates', () => {
  it('puts return in front of the last statement, not inside a multi-line chain', () => {
    expect(lastExpressionCandidates('const a = 1\na + 1;')[0]).toBe('const a = 1\nreturn (a + 1\n);')
    expect(lastExpressionCandidates('xs\n  .map(f)')[0]).toBe('return (xs\n  .map(f)\n)')
  })

  it('offers nothing when the last statement is a declaration or a block', () => {
    expect(lastExpressionCandidates('const a = 1')).toEqual([])
    expect(lastExpressionCandidates('if (a) {\n  b()\n}')).toEqual([])
    expect(lastExpressionCandidates('return 1')).toEqual([])
  })
})
