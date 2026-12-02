import { describe, expect, it } from 'vitest'
import { cm, initialState, type GameState, type MenuState } from '@orbrun/webtiles'
import { ForceCast } from '../src/force-cast'

// the cast list as crawl 0.34 sends it (spl-cast.cc `list_spells`), and its refusal with nothing in range (`cast_a_spell`)
const CAST = {
  tag: 'spell',
  flags: 0,
  title: { text: ' <lightgrey>Your spells (cast)                  Type                      Failure  Level' },
  items: [
    { text: 'a - Magic Dart                 Conjuration               1%        1' },
    { text: 'b - Shatter                    Earth                     8%        9' },
  ].map((it, i) => ({ ...it, hotkeys: [97 + i] })),
  last_hovered: 1,
} as unknown as MenuState
const REFUSED = "You can't see any susceptible monsters within range! (Use <w>Z</w> to cast anyway.)"

const state = (menus: MenuState[] = [], line?: string): GameState => {
  const st = initialState()
  st.menus = menus
  if (line) st.messages.lines = [{ text: line } as GameState['messages']['lines'][number]]
  return st
}

describe('casting anyway after crawl refuses for want of a target', () => {
  it("the cast menu's lit row, taken with Enter, is the spell offered, by name", () => {
    const f = new ForceCast()
    f.sent(cm.key(13), state([CAST]))
    expect(f.refused(state([], REFUSED))).toEqual({ letter: 'b', name: 'Shatter' })
  })
  it("a letter in the cast menu, or answering crawl's cast prompt after z, picks the spell", () => {
    const f = new ForceCast()
    f.sent(cm.input('a'), state([CAST]))
    expect(f.refused(state([], REFUSED))).toEqual({ letter: 'a', name: 'Magic Dart' })
    const g = new ForceCast()
    g.sent(cm.input('z'), state())
    g.sent(cm.input('b'), state())
    expect(g.refused(state([], REFUSED))).toEqual({ letter: 'b' })
  })
  it('offers each refusal once, and nothing for other lines or with no spell picked', () => {
    const f = new ForceCast()
    expect(f.refused(state([], REFUSED))).toBeNull()
    f.sent(cm.input('a'), state([CAST]))
    expect(f.refused(state([], 'You cast Magic Dart.'))).toBeNull()
    const st = state([], REFUSED)
    expect(f.refused(st)).not.toBeNull()
    expect(f.refused(st)).toBeNull()
  })
  it('a letter that answers no cast prompt picks nothing', () => {
    const f = new ForceCast()
    f.sent(cm.input('i'), state())
    expect(f.refused(state([], REFUSED))).toBeNull()
  })
})
