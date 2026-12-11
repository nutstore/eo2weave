import { describe, expect, it } from 'vitest'
import { getAgentModeEnhancement } from '../universal-system-prompt'

/**
 * The mode section is injected into every run, including delegated subagents.
 * A subagent has no `switch_agent_mode` tool (SUBAGENT_FORBIDDEN_TOOLS in
 * subagent/runtime.ts), so the sentence telling it to switch must not be
 * published either — a dead instruction is what made the tool look broken.
 */
describe('getAgentModeEnhancement', () => {
  it.each(['plan', 'act'] as const)('tells the main agent it can switch modes (%s)', (mode) => {
    const section = getAgentModeEnhancement(mode)
    expect(section).toContain('switch_agent_mode')
    expect(section).toContain(`## Agent Mode: ${mode === 'plan' ? 'Plan' : 'Act'}`)
  })

  it.each(['plan', 'act'] as const)('never mentions mode switching to a subagent (%s)', (mode) => {
    const section = getAgentModeEnhancement(mode, { canSwitchMode: false })
    expect(section).not.toContain('switch_agent_mode')
    // The capability boundary itself still has to be published: a subagent must
    // know what it cannot do, it just cannot change it.
    expect(section).toContain(`## Agent Mode: ${mode === 'plan' ? 'Plan' : 'Act'}`)
  })
})
