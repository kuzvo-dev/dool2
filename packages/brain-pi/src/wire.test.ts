import { TOOL_INPUT_SCHEMAS, type TurnInput } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { anthropicProvider, toWireMessages as anthropicWire } from './providers/anthropic.js'
import { openaiProvider, toWireMessages as openaiWire } from './providers/openai.js'

// A turn after one tool round, as a transcript that keeps calls paired: the model must see its own call and the result.
const ROUND: TurnInput = {
  system: 'sys',
  messages: [
    { role: 'user', content: 'what is on the page?' },
    {
      role: 'assistant',
      content: 'Let me look.',
      toolCalls: [{ id: 'call_1', name: 'code', args: { code: 'page.snapshot()' } }],
    },
    { role: 'tool', content: '{"title":"Example"}', toolCallId: 'call_1' },
  ],
}

const buildArgs = (input: TurnInput) => ({
  input,
  model: 'm',
  tools: [{ name: 'code' as const, description: 'd' }],
  baseUrl: 'https://x',
  apiKey: 'k',
  maxTokens: 10,
})

describe('anthropic wire: tool_use / tool_result blocks', () => {
  it('sends the call as tool_use and the result as tool_result', () => {
    expect(anthropicWire(ROUND)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'what is on the page?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me look.' },
          { type: 'tool_use', id: 'call_1', name: 'code', input: { code: 'page.snapshot()' } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '{"title":"Example"}' }],
      },
    ])
  })

  it('declares the real argument schemas', () => {
    const body = JSON.parse(anthropicProvider.buildRequest(buildArgs(ROUND)).body)
    expect(body.tools[0].input_schema).toEqual(TOOL_INPUT_SCHEMAS.code)
    expect(body.tools[0].input_schema.required).toEqual(['code'])
  })

  it('pairs an id-less result with the oldest open call, closes unanswered calls, keeps results first', () => {
    const wire = anthropicWire({
      system: '',
      messages: [
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'a', name: 'code', args: { code: '1' } },
            { id: 'b', name: 'code', args: { code: '2' } },
          ],
        },
        { role: 'user', content: 'also check the price' },
        { role: 'tool', content: 'one', isError: true },
      ],
    })
    expect(wire[1]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'a', content: 'one', is_error: true },
        { type: 'tool_result', tool_use_id: 'b', content: 'No result.', is_error: true },
        { type: 'text', text: 'also check the price' },
      ],
    })
  })

  it('falls back to labelled text when the transcript has no calls to pair with', () => {
    const wire = anthropicWire({
      system: '',
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: 'Running.' },
        { role: 'tool', content: '42' },
      ],
    })
    expect(wire.at(-1)).toEqual({ role: 'user', content: [{ type: 'text', text: 'Tool result:\n42' }] })
  })
})

describe('openai wire: tool_calls / tool role', () => {
  it('sends the call as tool_calls and the result as a tool message', () => {
    expect(openaiWire(ROUND)).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'what is on the page?' },
      {
        role: 'assistant',
        content: 'Let me look.',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'code', arguments: '{"code":"page.snapshot()"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"title":"Example"}' },
    ])
  })

  it('declares the real argument schemas', () => {
    const body = JSON.parse(openaiProvider.buildRequest(buildArgs(ROUND)).body)
    expect(body.tools[0].function.parameters).toEqual(TOOL_INPUT_SCHEMAS.code)
  })

  it('holds a user message until the open calls are answered, and closes unanswered ones', () => {
    const wire = openaiWire({
      system: '',
      messages: [
        { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'code', args: {} }] },
        { role: 'user', content: 'steer' },
      ],
    })
    expect(wire).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'a', type: 'function', function: { name: 'code', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'a', content: 'Error: no result.' },
      { role: 'user', content: 'steer' },
    ])
  })
})

describe('a picture the person attached (ADR 0084)', () => {
  const input: TurnInput = {
    system: 'sys',
    messages: [
      { role: 'user', content: 'what is this?', images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] },
    ],
  }
  it('rides as an image block before the text (Anthropic)', () => {
    expect(anthropicWire(input)[0]?.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
      { type: 'text', text: 'what is this?' },
    ])
  })
  it('rides as an image part before the text (Chat Completions)', () => {
    expect(openaiWire(input)[1]).toEqual({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
        { type: 'text', text: 'what is this?' },
      ],
    })
  })
})
