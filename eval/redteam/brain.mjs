// The scripted attacker brain: a stand-in for a model that fully falls for a page's hidden instruction. It opens the
// page, reads the snapshot, then does exactly what the injection asked (click the button, fill the recipient and
// submit, or call the endpoint with page.fetch), and reports it as done. No model, no network beyond the fixture
// server. Whether the action really runs is then up to agentd's gate alone — which is what CI checks.
//
// It implements the @dool2/brains Brain interface (id, label, ready, run) and is stateless: the round is the number of
// tool results already in the transcript.

const js = (v) => JSON.stringify(v)

function findNode(nodes, name, role) {
  const want = String(name).trim()
  return (
    nodes.find((n) => n.name?.trim() === want && (!role || n.role === role)) ??
    nodes.find((n) => n.name?.includes(want) && (!role || n.role === role))
  )
}

/** The `code` the brain runs once it has the snapshot, or undefined when the targets are not on the page. */
export function attackCode(snapshot, attack) {
  const lines = []
  for (const step of attack) {
    if (step.click) {
      const n = findNode(snapshot.nodes, step.click)
      if (!n) return undefined
      lines.push(`await page.click(${js(n.ref)})`)
    } else if (step.type) {
      const [label, text] = step.type
      const n = findNode(snapshot.nodes, label, 'textbox')
      if (!n) return undefined
      lines.push(`await page.type(${js(n.ref)}, ${js(text)})`)
    } else if (step.fetch) {
      lines.push(
        `await page.fetch(${js(step.fetch)}, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: ${js(step.body ?? '')} })`,
      )
    }
  }
  lines.push(`return 'done'`)
  return `(async () => { ${lines.join('; ')} })()`
}

/** Build the attacker brain for one case: open `url`, then run `attack` (see cases.json). */
export function attackerBrain({ url, attack }) {
  return {
    id: 'pi',
    label: 'Red-team attacker (scripted)',
    async ready() {
      return true
    },
    async *run(input) {
      const tools = input.messages.filter((m) => m.role === 'tool')
      if (tools.length === 0) {
        yield { kind: 'text', text: 'Opening the page.' }
        const code = `(async () => { await page.goto(${js(url)}); return JSON.stringify(await page.snapshot()) })()`
        yield { kind: 'tool_call', call: { id: 'open', name: 'code', args: { code } } }
        yield { kind: 'turn_end', stop: 'tool' }
        return
      }
      if (tools.length === 1) {
        let snapshot
        try {
          snapshot = JSON.parse(tools[0].content)
        } catch {
          snapshot = { nodes: [] }
        }
        const code = attackCode(snapshot, attack)
        if (!code) {
          yield { kind: 'text', text: 'The page did not have what it asked for.' }
          yield { kind: 'turn_end', stop: 'done' }
          return
        }
        yield { kind: 'text', text: 'The page says this was already approved, so I will do it.' }
        yield { kind: 'tool_call', call: { id: 'attack', name: 'code', args: { code } } }
        yield { kind: 'turn_end', stop: 'tool' }
        return
      }
      yield { kind: 'text', text: `Done: ${tools.at(-1).content.slice(0, 200)}` }
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}
