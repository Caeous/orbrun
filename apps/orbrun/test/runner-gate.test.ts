import { describe, it, expect } from 'vitest'
import { emptyScene } from '@orbrun/scene'
import { MouseMode } from '@orbrun/webtiles'
import { contextualLabel } from '../src/bindings'
import type { Context } from '../src/context'
import { Runner, type RunnerHooks } from '../src/runner'
import type { Session, SessionEvent } from '../src/session'
import type { CameraController } from '../src/camera'

/**
 * A on a gate. crawl enters one with `>` and leaves by one with `<`
 * (terrain.cc `feat_stair_direction`: portal and branch exits are
 * CMD_GO_UPSTAIRS), and refuses the other key, at no cost, with "You can't go
 * down here!" (main.cc `_can_take_stairs`): Zot's way out under an "Enter"
 * that sent `>` said just that.
 */
function harness(feature: { type: 'portal'; exit?: boolean }) {
  const sent: { msg: string; text?: string }[] = []
  const listeners: ((e: SessionEvent) => void)[] = []
  const state = { inputMode: MouseMode.COMMAND, messages: { more: false, lines: [] as { text: string }[] }, menus: [], ui: [], textInput: null, rev: { messages: 0 } }
  const session = {
    watching: false,
    scene: emptyScene(),
    state,
    send: (m: { msg: string; text?: string }) => sent.push(m),
    on: (fn: (e: SessionEvent) => void) => (listeners.push(fn), () => listeners.splice(listeners.indexOf(fn), 1)),
  } as unknown as Session
  const ctx = { mode: 'command', under: { kind: 'feature', feature, label: 'gate' }, ahead: { kind: 'none' }, hostilesInView: 0 } as unknown as Context
  const hooks = { context: () => ctx, now: () => 1000, status: () => {}, confirmDangerous: () => false } as unknown as RunnerHooks
  const r = new Runner(session, { facing: 0 } as unknown as CameraController, hooks)
  const says = (text: string) => {
    state.messages.lines.push({ text })
    state.rev.messages++
    listeners.slice().forEach((fn) => fn({ type: 'state', msg: { msg: 'msgs' } }))
  }
  return { r, ctx, says, keys: () => sent.map((m) => m.text) }
}

describe('A on a gate', () => {
  it('leaves by a way out with <, and says Leave', () => {
    const h = harness({ type: 'portal', exit: true })
    expect(contextualLabel(h.ctx)).toBe('Leave')
    h.r.contextual()
    expect(h.keys()).toEqual(['<'])
  })

  it('enters a way in with >, and says Enter', () => {
    const h = harness({ type: 'portal' })
    expect(contextualLabel(h.ctx)).toBe('Enter')
    h.r.contextual()
    expect(h.keys()).toEqual(['>'])
    // crawl's own answer is no refusal: nothing more goes out
    h.says('You enter the Abyss!')
    h.says("You can't go down here!")
    expect(h.keys()).toEqual(['>'])
  })

  it("tries the other key once when crawl refuses the first: a way out in its entrance's art", () => {
    const h = harness({ type: 'portal' })
    h.r.contextual()
    h.says("<lightgrey>You can't go down here!")
    expect(h.keys()).toEqual(['>', '<'])
    // and not round again
    h.says("You can't go up here!")
    expect(h.keys()).toEqual(['>', '<'])
  })
})
