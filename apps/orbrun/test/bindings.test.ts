import { describe, it, expect } from 'vitest'
import { Keys, MouseMode, initialState, reduce, type MenuState } from '@orbrun/webtiles'
import { actionLabel, armsTapOrHold, barLabels, bindingTable, buttonAction, contextualLabel, controlSheet, HOLD_MS, holdAction, NO_ACTION, promptLabels, resolve, screenKey, touchLabels } from '../src/bindings'
import { deriveMode, readiedAction, shopContext, type Context } from '../src/context'
import commands from '../data/commands.json'

const ctx = (over: Partial<Context>): Context => ({
  mode: 'command',
  layer: 'micro',
  ahead: { kind: 'none', label: '' },
  under: { kind: 'none', label: '' },
  hostilesInView: 0,
  monstersInView: 0,
  ...over,
})

describe('modes come from the server, never from message text', () => {
  it('maps every inputMode the official client knows', () => {
    const st = initialState()
    st.phase = 'playing' as typeof st.phase
    const expect_ = (mode: number, want: string) => {
      st.inputMode = mode
      expect(deriveMode(st)).toBe(want)
    }
    expect_(MouseMode.COMMAND, 'command')
    expect_(MouseMode.MORE, 'more')
    expect_(MouseMode.YESNO, 'yesno')
    expect_(MouseMode.PROMPT, 'prompt')
    expect_(MouseMode.TARGET, 'targeting')
    expect_(MouseMode.TARGET_DIR, 'targeting')
    expect_(MouseMode.TARGET_PATH, 'targeting')
    // macro capture reads raw keys: not command mode, so no facing-relative rewrite
    expect_(MouseMode.MACRO, 'macro')
  })
  it('a prompt read with a bare getch_ck, which leaves the server in NORMAL, is a prompt while its line is the last printed', () => {
    // god-prayer.cc `_prompt_ecu_worship`: the faded altar sets no mouse mode, so a rewritten `b` would reach it as another compass letter
    const st = initialState()
    st.phase = 'playing' as typeof st.phase
    st.inputMode = MouseMode.NORMAL
    st.messages.lines.push({ text: 'You kill the rat!', turn: 40, channel: 0 })
    expect(deriveMode(st)).toBe('command')
    st.messages.lines.push({ text: "This altar belongs to (a) Trog, (b) Okawaru or (c) Yredelemnul, but you can't tell which.\nPress the corresponding letter to learn more about a god, or press enter to convert or escape to cancel.", turn: 40, channel: 2 })
    expect(deriveMode(st)).toBe('prompt')
    // once the command is over the server waits for a command again, whatever was printed last
    st.inputMode = MouseMode.COMMAND
    expect(deriveMode(st)).toBe('command')
    // a line printed after the prompt means the command moved on without reading a key of ours
    st.inputMode = MouseMode.NORMAL
    st.messages.lines.push({ text: 'Okay, then.', turn: 40, channel: 0 })
    expect(deriveMode(st)).toBe('command')
  })
  it("an aim's line, left last as crawl leaves the targeter for NORMAL to run the shot, is no prompt", () => {
    // what crawl sends as a fired Magic Dart leaves the aim: the line was the targeter's, and the bar stays (spell-bar.ts)
    const st = initialState()
    st.phase = 'playing' as typeof st.phase
    reduce(st, { msg: 'input_mode', mode: MouseMode.TARGET })
    reduce(st, { msg: 'msgs', messages: [{ text: '<cyan>Aim: <lightgrey>a goblin, wielding a +0 dagger', channel: 2 }] })
    expect(deriveMode(st)).toBe('targeting')
    reduce(st, { msg: 'input_mode', mode: MouseMode.NORMAL })
    expect(deriveMode(st)).toBe('command')
  })
  it('a yes/no is the yes/no card however crawl asks it: its own popup menu, a menu footer, the message pane', () => {
    // prompt.cc `yesno` with `use_popup` (`prompt_menu`, on in every browser): fixture menu-prompt-1
    const st = initialState()
    st.phase = 'playing' as typeof st.phase
    st.inputMode = MouseMode.YESNO
    st.menus.push({ tag: 'prompt', items: [] } as unknown as (typeof st.menus)[number])
    expect(deriveMode(st)).toBe('yesno')
    // the shop's "Purchase items for 40 gold? (y/N)", asked in its footer
    st.menus[0].tag = 'shop'
    expect(deriveMode(st)).toBe('yesno')
    st.menus.length = 0
    expect(deriveMode(st)).toBe('yesno')
  })
  it('in macro capture the pad offers nothing that would send a rotated key', () => {
    const t = bindingTable(ctx({ mode: 'macro' }))
    for (const a of Object.values(t)) expect(a.kind).not.toBe('step')
    expect(resolve({ type: 'dir', source: 'dpad', dir: 0 }, ctx({ mode: 'macro' }))).toBeNull()
  })
})

describe('focus modes share one binding set', () => {
  const focusModes = ['popup', 'newgame', 'crt', 'yesno', 'prompt', 'dialog', 'ended'] as const
  it('A selects the focused item, B cancels, the bumpers page where there is a page, the d-pad moves the cursor', () => {
    for (const mode of focusModes) {
      const c = ctx({ mode })
      const t = bindingTable(c)
      // a yes/no has no cursor: its answers are its buttons (below)
      if (mode !== 'yesno') expect(t.A, mode).toEqual({ kind: 'focus', op: 'select' })
      // character creation's B is the screen's own step back, when it has one (below)
      if (mode !== 'yesno' && mode !== 'newgame') expect(t.B, mode).toEqual({ kind: 'focus', op: 'cancel' })
      expect(t.LB, mode).toBeUndefined()
      expect(t.START, mode).toBeUndefined()
      if (mode !== 'dialog' && mode !== 'yesno') {
        const paged = bindingTable(ctx({ mode, pageable: true }))
        expect(paged.LB, mode).toEqual({ kind: 'focus', op: 'pagePrev' })
        expect(paged.RB, mode).toEqual({ kind: 'focus', op: 'pageNext' })
      }
      expect(resolve({ type: 'dir', source: 'dpad', dir: 0 }, c)).toEqual({ kind: 'focus', op: 'prev' })
      expect(resolve({ type: 'dir', source: 'dpad', dir: 4 }, c)).toEqual({ kind: 'focus', op: 'next' })
      expect(resolve({ type: 'dir', source: 'dpad', dir: 6 }, c)).toEqual({ kind: 'focus', op: 'left' })
      expect(resolve({ type: 'dir', source: 'dpad', dir: 2 }, c)).toEqual({ kind: 'focus', op: 'right' })
      expect(resolve({ type: 'dirRepeat', source: 'dpad', dir: 4, n: 1 }, c)).toEqual({ kind: 'focus', op: 'next' })
      // diagonals mean nothing to a cursor
      expect(resolve({ type: 'dir', source: 'dpad', dir: 1 }, c)).toBeNull()
    }
  })
  it('never sends a raw arrow key from the tables: the overlays decide the fallback', () => {
    for (const mode of focusModes) {
      const a = resolve({ type: 'dir', source: 'dpad', dir: 4 }, ctx({ mode }))
      expect(a?.kind).toBe('focus')
    }
  })
  it('labels A and B from the focus cursor, falling back to close / confirm', () => {
    const focus = { label: 'Fighting', cancelLabel: null, index: 0, count: 12 }
    expect(actionLabel({ kind: 'focus', op: 'select' }, ctx({ mode: 'crt', focus }))).toBe('Fighting')
    expect(actionLabel({ kind: 'focus', op: 'cancel' }, ctx({ mode: 'crt', focus }))).toBe('Cancel')
    expect(actionLabel({ kind: 'focus', op: 'select' }, ctx({ mode: 'popup' }))).toBe('Close')
    expect(actionLabel({ kind: 'focus', op: 'cancel' }, ctx({ mode: 'popup' }))).toBe('Close')
    expect(actionLabel({ kind: 'focus', op: 'select' }, ctx({ mode: 'prompt' }))).toBe('Confirm')
  })
  it('a yes/no puts Yes on A and No on B, whatever crawl\'s default; an Always goes on X', () => {
    const c = ctx({ mode: 'yesno', prompt: { text: 'Really?', options: [{ hotkey: 'Y', label: 'Yes' }, { hotkey: 'N', label: 'No' }, { hotkey: 'A', label: 'Always' }], yesno: true, cancel: true, default: 'N' } })
    const t = bindingTable(c)
    expect(t.A).toEqual({ kind: 'prompt', hotkey: 'Y' })
    expect(t.B).toEqual({ kind: 'prompt', hotkey: 'N' })
    expect(t.X).toEqual({ kind: 'prompt', hotkey: 'A' })
    expect(actionLabel(t.A!, c)).toBe('Yes')
    expect(actionLabel(t.B!, c)).toBe('No')
    // nothing parsed: the two answers crawl always takes
    expect(bindingTable(ctx({ mode: 'yesno' })).A).toEqual({ kind: 'prompt', hotkey: 'Y' })
    // the d-pad has nothing to walk
    expect(resolve({ type: 'dir', source: 'dpad', dir: 2 }, c)).toEqual({ kind: 'focus', op: 'right' })
  })
  it('character creation: B is the screen\'s own step back, and crawl\'s Escape on the first screen', () => {
    expect(bindingTable(ctx({ mode: 'newgame' })).B).toMatchObject({ seq: [{ key: 27 }], label: 'Back' })
    expect(bindingTable(ctx({ mode: 'newgame', newgameBack: 32 })).B).toMatchObject({ seq: [{ key: 32 }], label: 'Back' })
    expect(bindingTable(ctx({ mode: 'newgame', newgameBack: 8 })).B).toMatchObject({ seq: [{ key: 8 }], label: 'Back' })
  })
  it('the skills screen is a crt menu: focus, not the server-hover menu set', () => {
    const crtMenu = { menu: { tag: 'skills', type: 'crt', items: [], flags: 0 } as never, hoverable: [], arrowsSelect: false, multiselect: false, wrap: false, filter: false, sections: false, anyMarked: false }
    const c = ctx({ mode: 'menu', menu: crtMenu, crtTag: 'skills' })
    expect(bindingTable(c).A).toEqual({ kind: 'focus', op: 'select' })
    expect(resolve({ type: 'dir', source: 'dpad', dir: 4 }, c)).toEqual({ kind: 'focus', op: 'next' })
    // an ordinary menu keeps the server hover
    const c2 = ctx({ mode: 'menu', menu: { ...crtMenu, menu: { tag: 'inventory', items: [], flags: 0 } as never } })
    expect(bindingTable(c2).A).toEqual({ kind: 'menu', op: 'select' })
    expect(resolve({ type: 'dir', source: 'dpad', dir: 4 }, c2)).toEqual({ kind: 'menu', op: 'next' })
    // left / right reach the server raw (the inventory's category pages); the bumpers walk the sections, where there are some
    expect(resolve({ type: 'dir', source: 'dpad', dir: 2 }, c2)).toEqual({ kind: 'menu', op: 'right' })
    expect(bindingTable(c2).LB).toBeUndefined()
    const c3 = ctx({ mode: 'menu', menu: { ...crtMenu, menu: { tag: 'inventory', items: [], flags: 0 } as never, sections: true } })
    expect(bindingTable(c3).LB).toEqual({ kind: 'menu', op: 'sectionPrev' })
    expect(bindingTable(c3).RB).toEqual({ kind: 'menu', op: 'sectionNext' })
  })
  it('X examines the hovered row of a menu that describes its rows; the label shows only on such a row', () => {
    const row = (letter: string) => ({ text: ` ${letter} - x`, hotkeys: [letter.charCodeAt(0)], level: 2 })
    const spells = { menu: { tag: 'spell', type: 'menu', items: [{ text: ' Spells', level: 1 }, row('a'), row('b')], flags: 0x40002, last_hovered: 1 } as never, hoverable: [1, 2], arrowsSelect: true, multiselect: false, wrap: false }
    const c = ctx({ mode: 'menu', menu: spells })
    expect(bindingTable(c).X).toEqual({ kind: 'menu', op: 'examine' })
    expect(actionLabel(bindingTable(c).X!, c)).toBe('Examine')
    expect(promptLabels(c).map((l) => l.button + ' ' + l.label)).toContain('X Examine')
    // on a header, or with no hover, the row has nothing to describe
    expect(promptLabels(ctx({ mode: 'menu', menu: { ...spells, menu: { ...(spells.menu as object), last_hovered: 0 } as never } })).map((l) => l.button)).not.toContain('X')
    expect(promptLabels(ctx({ mode: 'menu', menu: { ...spells, menu: { ...(spells.menu as object), last_hovered: -1 } as never } })).map((l) => l.button)).not.toContain('X')
    // the travel and prompt menus answer CMD_MENU_EXAMINE with nothing (Menu::examine_index), so the bar keeps quiet
    for (const tag of ['travel', 'prompt', 'game_menu']) {
      const c2 = ctx({ mode: 'menu', menu: { ...spells, menu: { ...(spells.menu as object), tag } as never } })
      expect(promptLabels(c2).map((l) => l.button), tag).not.toContain('X')
    }
    // the ones that describe: InvMenu's, spells, abilities, the stash search
    for (const tag of ['inventory', 'pickup', 'use_item', 'ability', 'stash']) {
      const c2 = ctx({ mode: 'menu', menu: { ...spells, menu: { ...(spells.menu as object), tag } as never } })
      expect(promptLabels(c2).map((l) => l.button + ' ' + l.label), tag).toContain('X Examine')
    }
  })
  it('newgame keeps its random / recommended shortcuts; an unparsed prompt keeps list and help', () => {
    const ng = bindingTable(ctx({ mode: 'newgame' }))
    expect(ng.X).toMatchObject({ kind: 'keys', label: 'Random' })
    expect(ng.Y).toMatchObject({ kind: 'keys', label: 'Recommended' })
    const bare = bindingTable(ctx({ mode: 'prompt' }))
    expect(bare.X).toMatchObject({ kind: 'keys', label: 'List' })
    // a parsed prompt is a plain focus set: its answers are chips, not face buttons
    const parsed = bindingTable(ctx({ mode: 'prompt', prompt: { text: '', options: [{ hotkey: 'w', label: 'wield' }], yesno: false, cancel: true } }))
    expect(parsed.X).toBeUndefined()
    expect(parsed.Y).toBeUndefined()
    expect(parsed.A).toEqual({ kind: 'focus', op: 'select' })
    expect(parsed.B).toEqual({ kind: 'focus', op: 'cancel' })
  })
  it('--more-- takes only the keys readkey_more takes: space, Escape, Enter', () => {
    // message.cc `readkey_more` drops every other key, so autoexplore (LT, `o`),
    // autofight (RT, Tab), wait (X) and the pack (Y) never dismiss a --more--
    const t = bindingTable(ctx({ mode: 'more' }))
    expect(t.A).toMatchObject({ kind: 'keys', seq: [{ key: Keys.SPACE }] })
    expect(t.B).toMatchObject({ kind: 'keys', seq: [{ key: Keys.ESC }] })
    // Enter is A there (screenKey): no Start beside it
    for (const b of ['X', 'Y', 'LT', 'RT', 'LB', 'RB', 'L3', 'R3', 'SELECT', 'START'] as const) expect(t[b]).toBeUndefined()
  })
  it('the --more-- chip under A reads as the pane\'s more row: its text, in the pane\'s white', () => {
    // the pane's more row is the server's more_text when it sent one, else --more--, in the page's white
    const t = bindingTable(ctx({ mode: 'more', moreText: '--more--' }))
    expect(actionLabel(t.A!, ctx({ mode: 'more', moreText: '--more--' }))).toBe('<white>--more--</white>')
    expect(actionLabel(t.A!, ctx({ mode: 'more', moreText: '<lightred>Press space</lightred>' }))).toBe('<white><lightred>Press space</lightred></white>')
    // without the pane's row (a hand-made context) the chip keeps its own word
    expect(actionLabel(t.A!, ctx({ mode: 'more' }))).toBe('--more--')
  })
  it('a prompt answer read off the log wears the colour the log gave the word', () => {
    const c = ctx({ mode: 'prompt', prompt: { text: '', options: [{ hotkey: 'S', label: '(S)trength', colour: 3 }, { hotkey: 'y', label: 'Yes' }], yesno: false, cancel: true } })
    expect(actionLabel({ kind: 'prompt', hotkey: 'S' }, c)).toBe('<cyan>(S)trength</cyan>')
    expect(actionLabel({ kind: 'prompt', hotkey: 'y' }, c)).toBe('Yes')
    // the focused answer on A carries its colour too (overlays.ts updatePrompt); an uncoloured one stays plain
    expect(actionLabel({ kind: 'focus', op: 'select' }, ctx({ mode: 'prompt', focus: { label: '(S)trength', colour: 15, cancelLabel: null, index: 0, count: 3 } }))).toBe('<white>(S)trength</white>')
    expect(actionLabel({ kind: 'focus', op: 'select' }, ctx({ mode: 'prompt', focus: { label: 'Dungeon', cancelLabel: null, index: 0, count: 3 } }))).toBe('Dungeon')
  })
})

describe('no button opens the palette', () => {
  const menu = { menu: { items: [], flags: 0 } as never, hoverable: [], arrowsSelect: false, multiselect: false, wrap: false }
  for (const c of [
    ctx({}),
    ctx({ mode: 'targeting' }),
    ctx({ mode: 'targeting', examining: { label: 'goblin' } as never }),
    ctx({ mode: 'levelmap' }),
    ctx({ mode: 'menu', menu }),
    ctx({ mode: 'menu', menu: { ...menu, shop: { mode: 'buy', canBuy: true } as never } }),
    ctx({ mode: 'crt' }),
    ctx({ mode: 'prompt' }),
    ctx({ mode: 'yesno' }),
    ctx({ mode: 'popup' }),
  ]) {
    it(c.mode + (c.examining ? ' (look)' : c.menu?.shop ? ' (shop)' : ''), () => {
      const actions = Object.values(bindingTable(c)).flatMap((a) => (a.kind === 'hold' ? [a.tap, a.hold] : [a]))
      expect(actions.filter((a) => a.kind === 'ui' && a.op === 'palette')).toEqual([])
    })
  }
})

describe('command catalogue', () => {
  type C = { id: string; mode: string; key?: string; ck?: string; label: string }
  const all = commands as C[]
  it('has a key for every entry and every CK name resolves', () => {
    for (const c of all) {
      expect(c.key !== undefined || c.ck !== undefined, c.id).toBe(true)
      if (c.ck) expect((Keys as Record<string, number>)[c.ck], c.ck).toBeTypeOf('number')
    }
  })
  it('has no duplicate ids within a section', () => {
    const seen = new Set<string>()
    for (const c of all) {
      expect(seen.has(c.mode + c.id), c.id).toBe(false)
      seen.add(c.mode + c.id)
    }
  })
  it('matches cmd-keys.h for the entries that used to be wrong', () => {
    const k = (id: string) => all.find((c) => c.id === id && c.mode === 'command')?.key
    expect(k('CMD_EXPERIENCE_CHECK')).toBe('E')
    expect(k('CMD_MACRO_ADD')).toBe('\x05') // Ctrl-E
    expect(k('CMD_GAME_MENU')).toBe('~')
    expect(k('CMD_AUTOFIRE')).toBe('p')
    expect(k('CMD_WEAR_JEWELLERY')).toBe('P')
    expect(k('CMD_FIRE_ITEM_NO_QUIVER')).toBe('F')
    for (const gone of ['CMD_TRAVEL_UP', 'CMD_LUA_CONSOLE', 'CMD_EXPLORE_ADJACENT', 'CMD_AUTOFIGHT_NOMOVE', 'CMD_PUT_ON_JEWELLERY', 'CMD_THROW_ITEM']) expect(k(gone), gone).toBeUndefined()
  })
  it('covers the command-mode keys the audit found unreachable', () => {
    const keys = new Set(all.filter((c) => c.mode === 'command').map((c) => c.key))
    for (const key of ['v', 'D', ';', '|', ')', '(', ']', '[', '"', '$', 'Z', '\\', '}', '\x04', '\x13', '\x17', '\x03', '\x14', '{', ':', '_', 'p', 'e', 'c', '`', '0']) expect(keys.has(key), JSON.stringify(key)).toBe(true)
  })
})

describe('direct command controls', () => {
  const stairsDown = { kind: 'feature' as const, feature: { type: 'stairs' as const, dir: 'down' as const }, label: 'stairs' }
  const ogre = { kind: 'monster' as const, monster: { id: 1, name: 'ogre' } as never, hostile: true, label: 'ogre' }
  it('a tap-or-hold binding waits for release, then splits on HOLD_MS', () => {
    const c = ctx({})
    expect(resolve({ type: 'press', button: 'LB', t: 0 }, c)).toBeNull()
    expect(resolve({ type: 'release', button: 'LB', t: 100, held: 100 }, c)).toMatchObject({ seq: [{ text: '.' }] })
    expect(resolve({ type: 'release', button: 'LB', t: 900, held: 900 }, c)).toBeNull()
    expect(holdAction('LB', c)).toMatchObject({ seq: [{ text: '5' }] })
  })
  it('a press that acted at once never becomes a tap when the server changes mode under it', () => {
    // A on a --more-- while standing on stairs: space goes on press, the
    // --more-- clears, and the release lands in command mode where A is the
    // contextual tap (Ascend). Only a press that opened a tap-or-hold arms
    // the release; game.ts `pad` drops the rest.
    const more = ctx({ mode: 'more' })
    expect(resolve({ type: 'press', button: 'A', t: 0 }, more)).toMatchObject({ seq: [{ key: 32 }] })
    expect(armsTapOrHold('A', more)).toBe(false)
    expect(armsTapOrHold('A', ctx({ mode: 'menu' }))).toBe(false)
    expect(armsTapOrHold('A', ctx({ mode: 'yesno' }))).toBe(false)
    const stairsUp = { kind: 'feature' as const, feature: { type: 'stairs' as const, dir: 'up' as const }, label: 'stairs' }
    const command = ctx({ under: stairsUp })
    expect(contextualLabel(command)).toBe('Ascend')
    expect(armsTapOrHold('A', command)).toBe(false)
    expect(armsTapOrHold('LB', command)).toBe(true)
    expect(armsTapOrHold('B', command)).toBe(false)
    expect(armsTapOrHold('Y', command)).toBe(false)
    expect(resolve({ type: 'press', button: 'Y', t: 0 }, command)).toEqual({ kind: 'ui', op: 'equipment' })
    expect(resolve({ type: 'release', button: 'Y', t: 100, held: 100 }, command)).toBeNull()
    // X acts on press in command mode too: its release is never a tap
    expect(armsTapOrHold('X', command)).toBe(false)
  })
  it('a held direction is a typewriter of single steps, never a run', () => {
    const c = ctx({})
    expect(resolve({ type: 'dir', source: 'lstick', dir: 0 }, c)).toEqual({ kind: 'step', dir: 0, turns: true })
    // every repeat tick offers one held step, never a Shift run
    const held = resolve({ type: 'dirRepeat', source: 'lstick', dir: 0, n: 1 }, c)
    expect(held).toEqual({ kind: 'step', dir: 0, turns: true, held: true })
    expect((held as { run?: boolean }).run).toBeUndefined()
    expect(resolve({ type: 'dirRepeat', source: 'dpad', dir: 4, n: 2 }, c)).toEqual({ kind: 'step', dir: 4, turns: true, held: true })
    // the stick walks under either trigger too; only a keyboard Shift+dir runs
    expect(resolve({ type: 'dirRepeat', source: 'lstick', dir: 0, n: 1 }, ctx({ layer: 'macro' }))).toEqual({ kind: 'step', dir: 0, turns: true, held: true })
    // the left stick is a d-pad: its left / right turn the camera rather than strafe
    expect(resolve({ type: 'dir', source: 'lstick', dir: 2 }, ctx({ layer: 'info' }))).toEqual({ kind: 'step', dir: 2, turns: true })
  })
  it('the d-pad and the left stick each say for themselves whether left and right turn', () => {
    const c = ctx({})
    // the settings the game reads (servers.ts leftRightTurns): here the stick strafes, the d-pad turns
    const turns = (source: 'dpad' | 'lstick') => source === 'dpad'
    expect(resolve({ type: 'dir', source: 'lstick', dir: 2 }, c, turns)).toEqual({ kind: 'step', dir: 2, turns: false })
    expect(resolve({ type: 'dir', source: 'dpad', dir: 2 }, c, turns)).toEqual({ kind: 'step', dir: 2, turns: true })
    // a held direction carries the same answer
    expect(resolve({ type: 'dirRepeat', source: 'lstick', dir: 6, n: 1 }, c, turns)).toEqual({ kind: 'step', dir: 6, turns: false, held: true })
    // asked nothing, both turn, as they always have
    expect(resolve({ type: 'dir', source: 'lstick', dir: 2 }, c)).toEqual({ kind: 'step', dir: 2, turns: true })
  })
  it('triggers are actions, never modifiers', () => {
    for (const layer of ['micro', 'macro', 'info'] as const) {
      const t = bindingTable(ctx({ layer }))
      expect(t.A).toEqual({ kind: 'contextual' })
      expect(t.RB).toMatchObject({ kind: 'hold', tap: { kind: 'fire' }, hold: { seq: [{ text: 'v' }], label: 'Reach' } })
      expect(t.RT).toEqual({ kind: 'fight' })
      expect(t.LT).toMatchObject({ seq: [{ text: 'o' }] })
      expect(t.X).toEqual({ kind: 'ui', op: 'commands' })
      expect(t.SELECT).toEqual({ kind: 'ui', op: 'levelmap' })
      expect(t.START).toEqual({ kind: 'ui', op: 'system' })
    }
  })
  it('the d-pad always moves, even with a trigger held', () => {
    for (const layer of ['micro', 'macro', 'info'] as const) {
      expect(resolve({ type: 'dir', source: 'dpad', dir: 1 }, ctx({ layer }))).toEqual({ kind: 'step', dir: 1, turns: true })
      expect(resolve({ type: 'dirRepeat', source: 'dpad', dir: 4, n: 1 }, ctx({ layer }))).toEqual({ kind: 'step', dir: 4, turns: true, held: true })
    }
  })
  it('offers wait/rest on LB only while hurt with nothing in view', () => {
    const hurt = ctx({ injured: true })
    const b = promptLabels(hurt).find((l) => l.button === 'LB')!
    expect(b).toMatchObject({ label: 'Wait', hold: 'Rest', contextual: true })
    // whole: nothing to rest for
    expect(promptLabels(ctx({})).find((l) => l.button === 'LB')).toBeUndefined()
    // a hostile in view: resting is not the move, so autofight takes the corner instead
    const fight = ctx({ injured: true, hostilesInView: 1 })
    expect(promptLabels(fight).find((l) => l.button === 'LB')).toBeUndefined()
    // not outside command mode
    expect(promptLabels(ctx({ injured: true, mode: 'menu' })).find((l) => l.button === 'LB')).toBeUndefined()
  })
  it('shows the server-provided readied action on RB when there is something to shoot', () => {
    const c = ctx({ readiedAction: 'Stone Arrow', hostilesInView: 1 })
    expect(promptLabels(c)).toContainEqual(expect.objectContaining({ button: 'RB', label: 'Stone Arrow' }))
    expect(buttonAction('RB', c)).toEqual({ kind: 'fire' })
    // a hostile ahead is a threat too, the same as autofight's
    expect(promptLabels(ctx({ readiedAction: 'Stone Arrow', ahead: ogre }))).toContainEqual(expect.objectContaining({ button: 'RB' }))
    // quivered but nothing in view: the corner stays quiet, as autofight's does
    expect(promptLabels(ctx({ readiedAction: 'Stone Arrow' })).find((l) => l.button === 'RB')).toBeUndefined()
    // with nothing quivered the bar does not volunteer it
    expect(actionLabel({ kind: 'fire' }, ctx({}))).toBe('Fire')
    expect(promptLabels(ctx({})).find((l) => l.button === 'RB')).toBeUndefined()
  })
  it('reads the readied action from the formatted quiver line; an empty quiver is no action', () => {
    expect(readiedAction('<brown>Throw: <lightgreen>23 darts (poison)')).toBe('Throw: 23 darts (poison)')
    expect(readiedAction('<brown>Cast: <lightgreen>Magic Dart (5%)')).toBe('Cast: Magic Dart')
    // quiver.cc quiver_description: the empty quiver is spelled out, not blank
    expect(readiedAction('<darkgrey>Nothing quivered</darkgrey>')).toBeUndefined()
    expect(readiedAction('')).toBeUndefined()
    expect(readiedAction(undefined)).toBeUndefined()
    expect(promptLabels(ctx({ hostilesInView: 1, readiedAction: readiedAction('<darkgrey>Nothing quivered</darkgrey>') })).find((l) => l.button === 'RB')).toBeUndefined()
  })
  it('A takes the stairs underfoot even with a monster ahead; RT offers autofight', () => {
    const c = ctx({ ahead: ogre, under: stairsDown })
    expect(contextualLabel(c)).toBe('Descend')
    expect(actionLabel({ kind: 'fight' }, c)).toBe('Autofight')
    expect(actionLabel({ kind: 'fight' }, ctx({}))).toBe('Autofight')
  })
  it('items on stairs use a chooser instead of a hold binding', () => {
    const c = ctx({ under: { ...stairsDown, items: 'a +0 mace' } })
    expect(contextualLabel(c)).toBe('Descend')
    expect(contextualLabel(c, true)).toBe('a +0 mace')
    expect(actionLabel({ kind: 'contextual' }, c)).toBe('Interact')
    expect(holdAction('A', c)).toBeNull()
    expect(actionLabel({ kind: 'contextual', alt: false }, c)).toBe('Descend')
    expect(actionLabel({ kind: 'contextual', alt: true }, c)).toBe('a +0 mace')
    expect(contextualLabel(ctx({ under: stairsDown }), true)).toBe(NO_ACTION)
  })
  it('RT fires on press and goes on fighting while held, as a held Tab does; releasing adds nothing', () => {
    const c = ctx({})
    expect(resolve({ type: 'press', button: 'RT', t: 0 }, c)).toEqual({ kind: 'fight' })
    for (let n = 1; n <= 20; n++) expect(resolve({ type: 'repeat', button: 'RT', n }, c)).toEqual({ kind: 'fight' })
    expect(resolve({ type: 'release', button: 'RT', t: 1000, held: 1000 }, c)).toBeNull()
  })
  it('held on the level map, the triggers keep zooming; nothing else there repeats', () => {
    const map = ctx({ mode: 'levelmap', mapCursorHome: true })
    expect(resolve({ type: 'repeat', button: 'RT', n: 3 }, map)).toMatchObject({ seq: [{ text: '}' }] })
    expect(resolve({ type: 'repeat', button: 'LT', n: 3 }, map)).toMatchObject({ seq: [{ key: 123 }] })
    for (const button of ['LB', 'RB', 'X', 'Y', 'L3', 'R3'] as const) expect(resolve({ type: 'repeat', button, n: 1 }, map), button).toBeNull()
  })
  it('a held RT stops where the swing led somewhere else: nothing repeats in a more, an aim or a menu', () => {
    for (const c of [ctx({ mode: 'more' }), ctx({ mode: 'targeting' }), ctx({ mode: 'targeting', examining: true }), ctx({ mode: 'menu' })]) {
      expect(resolve({ type: 'repeat', button: 'RT', n: 1 }, c)).toBeNull()
    }
  })
  it('the gear, the level map, actions and explore have direct buttons; either stick click examines', () => {
    const t = bindingTable(ctx({}))
    expect(t.Y).toEqual({ kind: 'ui', op: 'equipment' })
    expect(t.SELECT).toEqual({ kind: 'ui', op: 'levelmap' })
    expect(t.R3).toEqual({ kind: 'examine' })
    expect(t.L3).toEqual({ kind: 'examine' })
    expect(t.LT).toMatchObject({ seq: [{ text: 'o' }] })
    expect(t.X).toEqual({ kind: 'ui', op: 'commands' })
    expect(t.LB).toMatchObject({ kind: 'hold', tap: { seq: [{ text: '.' }] }, hold: { seq: [{ text: '5' }] } })
    expect(t.B).toMatchObject({ seq: [{ key: Keys.ESC }] })
  })
  it('the controls sheet describes Cancel, LB wait/rest and R3 examine', () => {
    const sheet = controlSheet()
    expect(sheet.find((r) => r.button === 'B')?.action).toEqual({ tap: 'Cancel' })
    expect(sheet.find((r) => r.button === 'LB')?.action).toEqual({ tap: 'Wait', hold: 'Rest' })
    expect(sheet.find((r) => r.button === 'R3')?.action).toEqual({ tap: 'Examine' })
  })
  it('RB held is the primary attack (`v`): Reach with reach, Attack without, as LB holds Rest', () => {
    const c = ctx({ hostilesInView: 1, reaches: true })
    expect(holdAction('RB', c)).toMatchObject({ seq: [{ text: 'v' }] })
    expect(resolve({ type: 'release', button: 'RB', t: HOLD_MS + 50, held: HOLD_MS + 50 }, c)).toBeNull()
    expect(barLabels(c).find((l) => l.button === 'RB')).toMatchObject({ label: 'Fire', hold: 'Reach' })
    expect(barLabels(ctx({ hostilesInView: 1 })).find((l) => l.button === 'RB')).toMatchObject({ hold: 'Attack' })
    expect(controlSheet().find((r) => r.button === 'RB')?.action).toEqual({ tap: 'Fire', hold: 'Reach' })
    // the aim it opens is any aim: A and RB strike where the cursor is
    expect(bindingTable(ctx({ mode: 'targeting' })).RB).toEqual({ kind: 'fire' })
  })
  it('the reach is the situation\'s own with a hostile in view, quivered or not, as rest is when hurt with none', () => {
    expect(promptLabels(ctx({ reaches: true, hostilesInView: 1 })).find((l) => l.button === 'RB')).toMatchObject({ label: 'Fire', hold: 'Reach' })
    expect(promptLabels(ctx({ reaches: true })).find((l) => l.button === 'RB')).toBeUndefined()
    expect(promptLabels(ctx({ hostilesInView: 1 })).find((l) => l.button === 'RB')).toBeUndefined()
  })
  it('the touch bar keeps an empty quiver\'s Fire a button while it reaches, for its hold', () => {
    const fireCell = (c: Context) => touchLabels(barLabels(c), c).find((l) => l.button === 'RB')
    expect(fireCell(ctx({ hostilesInView: 1 }))).toMatchObject({ idle: true })
    expect(fireCell(ctx({ hostilesInView: 1, reaches: true }))).not.toHaveProperty('idle')
  })
  it('the primary attack\'s aim says its verb rather than Fire', () => {
    const aim = ctx({ mode: 'targeting', aimVerb: 'Reach', cursor: { kind: 'monster', label: 'goblin' } as Context['cursor'] })
    expect(promptLabels(aim).map((l) => l.button + ' ' + l.label)).toEqual(['A Reach goblin', 'RB Reach goblin'])
  })
  it.each(['R3', 'L3'] as const)('%s examines once on press without repeating or acting on release', (button) => {
    const c = ctx({})
    expect(resolve({ type: 'press', button, t: 0 }, c)).toEqual({ kind: 'examine' })
    expect(armsTapOrHold(button, c)).toBe(false)
    expect(resolve({ type: 'repeat', button, n: 1 }, c)).toBeNull()
    expect(resolve({ type: 'release', button, t: 100, held: 100 }, c)).toBeNull()
  })
  it('A is only ever contextual: no bare step, no attack', () => {
    expect(contextualLabel(ctx({}))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ ahead: ogre }))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ ahead: { kind: 'wall', label: 'wall' } }))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ ahead: stairsDown }))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ ahead: { kind: 'door-closed', label: 'door' } }))).toBe('Open door')
  })
  it('items are picked up by A underfoot only; ahead A does nothing', () => {
    // crawl picks up from the cell you stand on: the player steps onto the pile and the prompt appears underfoot
    expect(contextualLabel(ctx({ ahead: { kind: 'item', label: 'dagger' } }))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ ahead: { kind: 'item', label: 'items' } }))).toBe(NO_ACTION)
    expect(contextualLabel(ctx({ under: { kind: 'item', label: 'a +0 halberd' } }))).toBe('a +0 halberd')
  })
  it('on a pile beside a door, A asks: the door, or pick up', () => {
    const under = { kind: 'item', label: 'a +0 halberd' } as const
    const shut = ctx({ under, ahead: { kind: 'door-closed', label: 'door' } })
    expect(actionLabel({ kind: 'contextual' }, shut)).toBe('Interact')
    expect(contextualLabel(shut)).toBe('Open door')
    expect(contextualLabel(shut, true)).toBe('a +0 halberd')
    const open = ctx({ under, ahead: { kind: 'feature', feature: { type: 'door', state: 'open' }, label: 'open door' } })
    expect(contextualLabel(open)).toBe('Close door')
    // stairs under the pile keep their own chooser: the door is not asked about
    expect(contextualLabel(ctx({ under: { ...stairsDown, items: 'a +0 mace' }, ahead: { kind: 'door-closed', label: 'door' } }))).toBe('Descend')
  })
  it('Start is Enter only where Enter is not A: a menu of marks with a mark, and macro capture', () => {
    // everywhere else the keyboard's Enter is A (screenKey), and a Start beside it would say the same thing twice
    for (const mode of ['menu', 'popup', 'prompt', 'yesno', 'crt', 'newgame', 'dialog', 'targeting', 'levelmap', 'more'] as const) {
      expect(bindingTable(ctx({ mode })).START, mode).toBeUndefined()
    }
    const menu = (anyMarked: boolean) => ({ menu: { tag: 'pickup', items: [], flags: 0x40004 } as never, hoverable: [], arrowsSelect: true, multiselect: true, wrap: false, filter: false, sections: false, anyMarked })
    expect(bindingTable(ctx({ mode: 'menu', menu: menu(true) })).START).toMatchObject({ seq: [{ key: Keys.ENTER }], label: 'accept' })
    expect(bindingTable(ctx({ mode: 'menu', menu: menu(false) })).START).toBeUndefined()
    expect(bindingTable(ctx({ mode: 'macro' })).START).toMatchObject({ seq: [{ key: Keys.ENTER }] })
    expect(bindingTable(ctx({ mode: 'menu' })).A).toEqual({ kind: 'menu', op: 'select' })
    expect(bindingTable(ctx({ mode: 'menu' })).RT).toBeUndefined()
  })
})

describe('look mode (x): A describes, named for what the cursor rests on', () => {
  // directn.cc: `x` is `just_looking`; `v` is CMD_TARGET_DESCRIBE, while Enter and `.` select, which do_look_around turns into travel
  const look = (over: Partial<Context> = {}) => ctx({ mode: 'targeting', examining: true, ...over })
  it('A sends v as "Examine <thing>", X travels with `.`, Y is help, B cancels, bumpers cycle monsters and triggers objects', () => {
    const t = bindingTable(look({ monstersInView: 1, cursor: { kind: 'monster', monster: {} as never, hostile: true, label: 'goblin' } }))
    expect(t.A).toEqual({ kind: 'examine' })
    expect(t.X).toMatchObject({ seq: [{ text: '.' }], label: 'Travel here' })
    expect(t.Y).toMatchObject({ seq: [{ text: '?' }], label: 'Help' })
    expect(t.B).toMatchObject({ seq: [{ key: Keys.ESC }] })
    expect(t.LB).toMatchObject({ seq: [{ text: '-' }] })
    expect(t.RB).toMatchObject({ seq: [{ text: '+' }] })
    // cmd-keys.h: `/` CMD_TARGET_OBJ_CYCLE_BACK, `*` CMD_TARGET_OBJ_CYCLE_FORWARD
    expect(t.LT).toMatchObject({ seq: [{ text: '/' }] })
    expect(t.RT).toMatchObject({ seq: [{ text: '*' }] })
    // with no monster in view the bumpers have nothing to cycle
    expect(bindingTable(look()).LB).toBeUndefined()
  })
  it('the corner shows the three keys the server prompts ("? - help, v - describe, . - travel"), A naming the monster, the pile, the feature, or "here"', () => {
    const show = (c: Context) => promptLabels(c).map((l) => l.button + ' ' + l.label)
    expect(show(look({ cursor: { kind: 'monster', monster: {} as never, hostile: true, label: 'goblin' } }))).toEqual(['A Examine goblin', 'X Travel here', 'Y Help'])
    expect(show(look({ cursor: { kind: 'item', label: 'a +0 halberd' } }))).toEqual(['A Examine a +0 halberd', 'X Travel here', 'Y Help'])
    expect(show(look({ cursor: { kind: 'feature', feature: { type: 'stairs', dir: 'down' } as never, label: 'stone staircase' } }))).toEqual(['A Examine stone staircase', 'X Travel here', 'Y Help'])
    expect(show(look({ cursor: { kind: 'none', label: 'here' } }))).toEqual(['A Examine here', 'X Travel here', 'Y Help'])
    expect(show(look())).toEqual(['A Examine here', 'X Travel here', 'Y Help'])
  })
  it('an aim (a throw, a spell) is shaped like the look: A fires, named for the target; X describes', () => {
    const aim = ctx({ mode: 'targeting', cursor: { kind: 'monster', monster: {} as never, hostile: true, label: 'goblin' } })
    const t = bindingTable(aim)
    expect(t.A).toEqual({ kind: 'fire' })
    expect(t.X).toMatchObject({ seq: [{ text: 'v' }] })
    expect(promptLabels(aim).map((l) => l.button + ' ' + l.label)).toEqual(['A Fire at goblin', 'RB Fire at goblin'])
    expect(promptLabels(ctx({ mode: 'targeting' })).map((l) => l.label)).toEqual(['Fire', 'Fire'])
  })
  it('Y cycles the quiver inside the aim, and the corner shows it while something is quivered', () => {
    // cmd-keys.h targeting: `)` CMD_TARGET_CYCLE_QUIVER_FORWARD, `(` CMD_TARGET_CYCLE_QUIVER_BACKWARD
    const aim = ctx({ mode: 'targeting', readiedAction: 'Throw: 23 darts', aimQuiver: true })
    expect(bindingTable(aim).Y).toMatchObject({ kind: 'hold', tap: { seq: [{ text: ')' }] }, hold: { seq: [{ text: '(' }] } })
    // a spell's aim prints no "Q - select action": there is no quiver to cycle
    expect(bindingTable(ctx({ mode: 'targeting', readiedAction: 'Throw: 23 darts' })).Y).toBeUndefined()
    expect(promptLabels(aim).map((l) => l.button + ' ' + l.label)).toContainEqual('Y Next quiver')
    // nothing quivered, and nothing to cycle: the corner keeps the aim's own prompts
    expect(promptLabels(ctx({ mode: 'targeting' })).map((l) => l.button)).not.toContain('Y')
    // a look is not an aim: the quiver has no place there (Y is the server's own help prompt)
    expect(bindingTable(look({ readiedAction: 'Throw: 23 darts' })).Y).toMatchObject({ seq: [{ text: '?' }] })
  })
  it('RB is the same action before and inside the aim, so tapping it fires shot after shot as `f f f` does', () => {
    // the second tap may land either side of the server reporting the aim; both send f (CMD_TARGET_SELECT inside the prompt).
    // On the map RB is a tap-or-hold, so its shot goes on release; inside the aim it goes on press
    expect(resolve({ type: 'press', button: 'RB', t: 0 }, ctx({}))).toBeNull()
    expect(resolve({ type: 'release', button: 'RB', t: 100, held: 100 }, ctx({}))).toEqual({ kind: 'fire' })
    expect(resolve({ type: 'press', button: 'RB', t: 0 }, ctx({ mode: 'targeting' }))).toEqual({ kind: 'fire' })
    // holding never repeats, as with every button
    expect(resolve({ type: 'repeat', button: 'RB', n: 1 }, ctx({ mode: 'targeting' }))).toBeNull()
    // the aim's other bumper walks the targets, when there is more than one; `-` is left to the palette
    expect(bindingTable(ctx({ mode: 'targeting', hostilesInView: 2 })).LB).toMatchObject({ seq: [{ text: '+' }] })
    expect(bindingTable(ctx({ mode: 'targeting', hostilesInView: 1 })).LB).toBeUndefined()
    // a look is not an aim: RB there stays what the look table says
    expect(bindingTable(look()).RB).not.toEqual({ kind: 'fire' })
  })
  it('the d-pad still moves the cursor, facing-relative', () => {
    expect(resolve({ type: 'dir', source: 'dpad', dir: 0 }, look())).toEqual({ kind: 'cursor', dir: 0 })
  })
})

describe('the shop menu', () => {
  // rows as ShopEntry::get_text prints them; the more line as ShopMenu::update_help sets it
  const row = (letter: string, sign: string, name: string) => ({ text: `<lightgreen>${letter} ${sign} </lightgreen><lightgrey>  30 gold   ${name}</lightgrey>`, hotkeys: [letter.charCodeAt(0)] })
  const shopMenu = (mode: 'buy' | 'examine' | 'none', rows: ReturnType<typeof row>[], hovered = 0) => {
    const modeText = mode === 'buy' ? '[<w>!</w>] <w>buy</w>|examine items' : mode === 'examine' ? '[<w>!</w>] buy|<w>examine</w> items' : ''
    return { tag: 'shop', flags: 0x0004, title: { text: 'Welcome' }, more: `<yellow>You have 100 gold pieces.</yellow>\n[<w>Esc</w>] exit          ${modeText}`, alt_more: '', total_items: rows.length, items: rows, last_hovered: hovered }
  }
  const shopCtx = (mode: 'buy' | 'examine' | 'none', rows: ReturnType<typeof row>[], hovered = 0): Context => {
    const menu = shopMenu(mode, rows, hovered) as unknown as MenuState
    return ctx({ mode: 'menu', menu: { menu, hoverable: rows.map((_, i) => i), arrowsSelect: false, multiselect: true, wrap: false, shop: shopContext(menu) } })
  }
  it('reads the mode and each row\'s mark from what the server printed', () => {
    const s = shopContext(shopMenu('buy', [row('a', '-', 'a potion'), row('b', '+', 'a scroll'), row('c', '$', 'a wand')], 1) as unknown as MenuState)
    expect(s).toEqual({ canBuy: true, mode: 'buy', hoveredMarked: true, hoveredListed: false, anyMarked: true, anyListed: true })
    const e = shopContext(shopMenu('examine', [row('a', '-', 'a potion')]) as unknown as MenuState)
    expect(e.mode).toBe('examine')
    expect(e.canBuy).toBe(true)
    const v = shopContext(shopMenu('none', [row('a', '$', 'a potion')]) as unknown as MenuState)
    expect(v).toMatchObject({ canBuy: false, mode: 'examine', hoveredListed: true })
  })
  it('every button that stands for a footer switch wears that switch\u2019s own words, lower case and all', () => {
    const c = shopCtx('buy', [row('a', '-', 'a potion'), row('b', '+', 'a scroll')])
    const t = bindingTable(c)
    expect(t.A).toEqual({ kind: 'menu', op: 'select' })
    expect(actionLabel(t.A!, c)).toBe('mark item for purchase')
    expect(t.Y).toEqual({ kind: 'menu', op: 'altSelect' })
    expect(actionLabel(t.Y!, c)).toBe('put item on shopping list')
    expect(actionLabel(t.B!, c)).toBe('exit')
    expect(t.X).toMatchObject({ kind: 'keys', seq: [{ text: '!' }], label: 'buy|examine items' })
    expect(t.START).toMatchObject({ kind: 'keys', seq: [{ key: Keys.ENTER }], label: 'buy marked items' })
    expect(t.LT).toMatchObject({ kind: 'keys', seq: [{ text: '$' }], label: 'List marked' })
    expect(t.R3).toMatchObject({ kind: 'keys', seq: [{ text: '/' }] })
    // the letters read the same on a marked row, as the footer's own line does
    const c2 = shopCtx('buy', [row('a', '-', 'a potion'), row('b', '+', 'a scroll')], 1)
    expect(actionLabel(bindingTable(c2).A!, c2)).toBe('mark item for purchase')
    expect(actionLabel(bindingTable(c2).Y!, c2)).toBe('put item on shopping list')
    // the d-pad still hovers rows
    expect(resolve({ type: 'dir', source: 'dpad', dir: 4 }, c)).toEqual({ kind: 'menu', op: 'next' })
  })
  it('with nothing marked, Enter buys the shopping list, or nothing at all', () => {
    const listed = shopCtx('buy', [row('a', '$', 'a potion')])
    expect(bindingTable(listed).START).toMatchObject({ label: 'buy shopping list' })
    expect(bindingTable(listed).LT).toMatchObject({ label: 'Mark listed' })
    const bare = shopCtx('buy', [row('a', '-', 'a potion')])
    // purchase_selected with nothing marked and nothing listed does nothing: no Start to press
    expect(bindingTable(bare).START).toBeUndefined()
    expect(bindingTable(bare).LT).toBeUndefined()
  })
  it('R3 names the order the footer is sorting by', () => {
    const rows = [row('a', '-', 'a potion')]
    const menu = { ...shopMenu('buy', rows), more: `[<w>/</w>] sort (price)   [<w>Enter</w>] buy marked items` } as unknown as MenuState
    const c = ctx({ mode: 'menu', menu: { menu, hoverable: [0], arrowsSelect: false, multiselect: true, wrap: false, shop: shopContext(menu) } })
    expect(bindingTable(c).R3).toMatchObject({ seq: [{ text: '/' }], label: 'sort (price)' })
    // a shop that printed no sort line leaves the bare verb
    expect(bindingTable(shopCtx('buy', rows)).R3).toMatchObject({ label: 'Sort' })
  })
  it('in examine mode A describes; a view-only shop offers no buy or mode switch', () => {
    const ex = shopCtx('examine', [row('a', '-', 'a potion')])
    expect(actionLabel(bindingTable(ex).A!, ex)).toBe('examine item')
    expect(bindingTable(ex).X).toMatchObject({ label: 'buy|examine items' })
    expect(bindingTable(ex).START).toMatchObject({ label: 'describe' })
    const view = shopCtx('none', [row('a', '-', 'a potion')])
    expect(bindingTable(view).X).toBeUndefined()
    expect(actionLabel(bindingTable(view).A!, view)).toBe('examine item')
  })
})

describe('the action bar shows only what the situation created', () => {
  const goblin = { kind: 'monster', monster: { name: 'goblin' } as never, hostile: true, label: 'goblin' } as const
  const stairsDown = { kind: 'feature', feature: { type: 'stairs', dir: 'down' } as never, label: 'stairs' } as const
  const show = (c: Context) => promptLabels(c).map((l) => l.button + ' ' + l.label + (l.hold ? ' / ' + l.hold : ''))

  it('an empty corridor prompts nothing: no Wait, Inventory, Explore, Move or Look', () => {
    expect(show(ctx({}))).toEqual([])
    expect(barLabels(ctx({})).length).toBeGreaterThan(5)
  })
  it('a hostile ahead shows the forward attack; autofight is a lesson, not a standing prompt', () => {
    const c = ctx({ ahead: goblin, hostilesInView: 1 })
    expect(show(c)).toEqual(['LSTICK_UP Attack goblin'])
    const attack = promptLabels(c).find((l) => l.button === 'LSTICK_UP')!
    expect(attack.action).toMatchObject({ kind: 'step', dir: 0 })
    expect(resolve({ type: 'dir', source: 'lstick', dir: 0 }, c)).toMatchObject(attack.action)
  })
  it('never offers the forward attack for friendlies or outside command mode', () => {
    expect(show(ctx({ ahead: { ...goblin, hostile: false } }))).toEqual([])
    for (const mode of ['targeting', 'levelmap', 'menu', 'prompt', 'more', 'spectating'] as const) {
      expect(promptLabels(ctx({ mode, ahead: goblin, hostilesInView: 1 })).some((l) => l.button === 'LSTICK_UP')).toBe(false)
    }
  })
  it('a hostile in view but not ahead leaves the corner to the pad lessons (gamepad-hints teaches RT)', () => {
    expect(show(ctx({ hostilesInView: 2 }))).toEqual([])
  })
  it('the D:1 exit prompts Leave dungeon, never Enter or Ascend: `<` there asks to give up the game (main.cc _prompt_stairs)', () => {
    const exit = { kind: 'feature' as const, feature: { type: 'stairs' as const, dir: 'up' as const, exit: true }, label: 'exit from the dungeon' }
    expect(show(ctx({ under: exit }))).toEqual(['A Leave dungeon'])
  })
  it('stairs underfoot prompt Descend on A, or Interact when items also lie there', () => {
    expect(show(ctx({ under: stairsDown }))).toEqual(['A Descend'])
    expect(show(ctx({ under: { ...stairsDown, items: 'a +0 mace' } }))).toEqual(['A Interact'])
  })
  it('a shop is named by its wares, as the map labels it (scene-webtiles shopLabel)', () => {
    const shop = { kind: 'feature' as const, feature: { type: 'shop' as const }, label: 'weapon shop' }
    expect(show(ctx({ under: shop }))).toEqual(['A Weapon shop'])
  })
  it('items underfoot prompt A; items ahead do not', () => {
    expect(show(ctx({ ahead: { kind: 'item', label: 'scroll of identify' } }))).toEqual([])
    // underfoot the server named the pile (item_check's line); the label carries the name
    expect(show(ctx({ under: { kind: 'item', label: 'a +0 halberd' } }))).toEqual(['A a +0 halberd'])
  })
  it('old layer values do not reveal modifier controls', () => {
    expect(show(ctx({ layer: 'macro' }))).toEqual([])
    expect(show(ctx({ layer: 'info', hostilesInView: 1 }))).toEqual([])
  })
  it('a menu of marks shows Start once something is marked; a shop shows its marks and what Enter buys', () => {
    const menu = { menu: { tag: 'inv', type: 'menu', items: [], flags: 0 } as never, hoverable: [], arrowsSelect: false, multiselect: false, wrap: false, filter: false, sections: false, anyMarked: false }
    expect(show(ctx({ mode: 'menu', menu }))).toEqual([])
    expect(show(ctx({ mode: 'menu', menu: { ...menu, multiselect: true, anyMarked: true } }))).toEqual(['START accept'])
    const shop = { canBuy: true, mode: 'buy', hoveredMarked: true, hoveredListed: false, anyMarked: true, anyListed: false } as const
    expect(show(ctx({ mode: 'menu', menu: { ...menu, shop } }))).toEqual(['A mark item for purchase', 'X buy|examine items', 'Y put item on shopping list', 'LT List marked', 'START buy marked items'])
    // nothing marked: the flip still shows, since the footer's `[!] buy|examine items` is the only way to it on a pad
    const bare = { ...shop, hoveredMarked: false, anyMarked: false } as const
    expect(show(ctx({ mode: 'menu', menu: { ...menu, shop: bare } }))).toEqual(['A mark item for purchase', 'X buy|examine items', 'Y put item on shopping list'])
    expect(show(ctx({ mode: 'menu', menu: { ...menu, shop: { ...bare, mode: 'examine' } } }))).toEqual(['A examine item', 'X buy|examine items', 'Y put item on shopping list'])
    // a view-only shop has no mode to flip
    expect(show(ctx({ mode: 'menu', menu: { ...menu, shop: { ...bare, canBuy: false, mode: 'examine' } } }))).toEqual(['A examine item', 'Y put item on shopping list'])
  })
  it('a prompt shows its answers without a Start confirmation hint', () => {
    expect(show(ctx({ mode: 'yesno' }))).toEqual(['A Yes'])
    expect(show(ctx({ mode: 'popup' }))).toEqual([])
    expect(show(ctx({ mode: 'popup', focus: { label: 'Wield', cancelLabel: null, index: 0, count: 3 } }))).toEqual(['A Wield'])
  })
  it('a popup puts its first action on X: the examine screen cycles Description | Status | Quote', () => {
    const c = ctx({ mode: 'popup', popupActions: [{ key: '!', label: 'Status' }, { key: 'x', label: 'Xamine' }] })
    expect(show(c)).toEqual(['X Status'])
    expect(bindingTable(c).X).toEqual({ kind: 'ui', op: 'popupAction', arg: 0 })
    expect(bindingTable(ctx({ mode: 'popup', popupActions: [] })).X).toBeUndefined()
    expect(bindingTable(ctx({ mode: 'dialog' })).X).toBeUndefined()
  })
  it("a popup whose verbs nothing lights puts the rest on Y and the triggers: the overview's altars and shops", () => {
    const actions = [{ key: 'G', label: '(G) Travel' }, { key: '_', label: '(_) Altar' }, { key: '$', label: '($) Shops' }, { key: '!', label: '(!) Annotate' }]
    const overview = ctx({ mode: 'popup', popupActions: actions, focus: { label: null, cancelLabel: null, index: -1, count: 4 } })
    expect(show(overview)).toEqual(['X (G) Travel', 'Y (_) Altar', 'LT ($) Shops', 'RT (!) Annotate'])
    // a describe popup lights its verbs for the d-pad: A takes the lit one, and only the first has a button
    const item = ctx({ mode: 'popup', popupActions: actions, focus: { label: '(G) Travel', cancelLabel: null, index: 0, count: 4 } })
    expect(bindingTable(item).Y).toBeUndefined()
  })
  it("the travel menu's other list is on Y, in its title's words", () => {
    const menu = { menu: { tag: 'travel', items: [], flags: 0 } as never, hoverable: [], arrowsSelect: true, multiselect: false, wrap: false, filter: false, sections: false, anyMarked: false }
    expect(bindingTable(ctx({ mode: 'menu', menu: { ...menu, listSwitch: { key: '_', label: 'list branches' } } })).Y).toMatchObject({ kind: 'keys', seq: [{ text: '_' }], label: 'list branches' })
    expect(bindingTable(ctx({ mode: 'menu', menu })).Y).toBeUndefined()
  })
  it('a --more-- names itself on A, with the other prompts', () => {
    expect(show(ctx({ mode: 'more' }))).toEqual(['A --more--'])
  })
})

describe('on a screen the keyboard is a pad (screenKey)', () => {
  const menu = (multiselect: boolean) => ({ menu: { tag: 'pickup', items: [], flags: 0 } as never, hoverable: [], arrowsSelect: true, multiselect, wrap: false, filter: false, sections: false, anyMarked: false })
  it('Enter is A, Escape is B, the arrows are the d-pad, on every screen with a cursor', () => {
    for (const mode of ['popup', 'newgame', 'crt', 'prompt', 'dialog', 'ended'] as const) {
      const c = ctx({ mode })
      expect(screenKey('Enter', c), mode).toEqual({ button: 'A' })
      expect(screenKey('Escape', c), mode).toEqual({ button: 'B' })
      expect(screenKey(' ', c), mode).toEqual({ button: 'A' })
      expect(screenKey('ArrowUp', c), mode).toEqual({ dir: 0 })
      expect(screenKey('ArrowRight', c), mode).toEqual({ dir: 2 })
      expect(screenKey('ArrowDown', c), mode).toEqual({ dir: 4 })
      expect(screenKey('ArrowLeft', c), mode).toEqual({ dir: 6 })
      expect(screenKey('PageDown', c), mode).toEqual({ button: 'RB' })
      expect(screenKey('a', c), mode).toBeNull()
    }
    const m = ctx({ mode: 'menu', menu: menu(false) })
    expect(screenKey('Enter', m)).toEqual({ button: 'A' })
    expect(screenKey('ArrowDown', m)).toEqual({ dir: 4 })
    // a menu pages itself (menu-nav.ts)
    expect(screenKey('PageDown', m)).toBeNull()
  })
  it('text to read keeps its Space and its paging keys', () => {
    const c = ctx({ mode: 'popup' })
    expect(screenKey(' ', c, true)).toBeNull()
    expect(screenKey('PageDown', c, true)).toBeNull()
    expect(screenKey('Enter', c, true)).toEqual({ button: 'A' })
  })
  it('a menu of marks: Enter takes what is marked (Start), Space marks (A)', () => {
    const m = ctx({ mode: 'menu', menu: menu(true) })
    expect(screenKey('Enter', m)).toEqual({ button: 'START' })
    expect(screenKey(' ', m)).toEqual({ button: 'A' })
  })
  it("a yes/no: Enter and Space are crawl's own, its default answer; Escape is B, No", () => {
    const c = ctx({ mode: 'yesno' })
    expect(screenKey('Enter', c)).toBeNull()
    expect(screenKey(' ', c)).toBeNull()
    expect(screenKey('Escape', c)).toEqual({ button: 'B' })
    expect(buttonAction('B', c)).toEqual({ kind: 'prompt', hotkey: 'N' })
  })
  it('an aim, a look, the level map and a --more--: Enter and Escape are A and B, the arrows stay direction keys', () => {
    for (const mode of ['targeting', 'levelmap', 'more'] as const) {
      const c = ctx({ mode })
      expect(screenKey('Enter', c), mode).toEqual({ button: 'A' })
      expect(screenKey('Escape', c), mode).toEqual({ button: 'B' })
      expect(screenKey('ArrowUp', c), mode).toBeNull()
      expect(screenKey(' ', c), mode).toBeNull()
    }
    // look mode: Enter describes, as A does
    expect(buttonAction('A', ctx({ mode: 'targeting', examining: true }))).toEqual({ kind: 'examine' })
  })
  it('on the map, in a text field, and in macro capture, every key is its own', () => {
    for (const mode of ['command', 'text', 'macro', 'spectating', 'lobby'] as const) {
      for (const key of ['Enter', 'Escape', ' ', 'ArrowUp']) expect(screenKey(key, ctx({ mode })), mode + key).toBeNull()
    }
  })
})
