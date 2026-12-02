import { formattedStringToText, type ClientMessage, type GameState, type MenuState } from '@orbrun/webtiles'
import { actionTabOf } from './action-tabs'

/**
 * Casting anyway, for a pad or a finger. With no hostile in range, crawl
 * refuses a spell that does not need one ("You can't see any susceptible
 * monsters within range! (Use Z to cast anyway.)", spl-cast.cc
 * `cast_a_spell`) and leaves the keyboard's `Z` (CMD_FORCE_CAST_SPELL) as the
 * way through: Shatter at the walls of a sealed vault, Ozocubu's Armour
 * before a fight. The refusal names no spell, so the letter is kept as it
 * goes out (`ForceCast.sent`), and the refusal offers `Z` with it.
 */
export class ForceCast {
  /** `z` or `Z` went out in command mode, and crawl's next letter answers "Cast which spell?" */
  private asking = false
  /** the spell last chosen to cast, by its letter and the cast menu's line for it */
  private chosen: { letter: string; name?: string } | null = null
  /** the refusal already offered, so one line is offered once */
  private offered: unknown = null

  /** Note a key going out: the cast's own, or the letter that picks the spell. */
  sent(msg: ClientMessage, state: GameState) {
    const menu = state.menus.at(-1)
    const letter = keyLetter(msg)
    if (menu && actionTabOf(menu) === 'spells') {
      // the cast menu: a letter picks its row; Enter or Space take the lit one (overlays.ts menu select)
      const row = letter ? rowFor(menu, letter) : msg.msg === 'key' && (msg.keycode === 13 || msg.keycode === 32) ? menu.last_hovered : -1
      const hk = row >= 0 ? menu.items[row]?.hotkeys?.[0] : undefined
      if (hk !== undefined) this.chosen = { letter: String.fromCharCode(hk), name: spellName(menu, row) }
      this.asking = false
      return
    }
    if (letter === 'z' || letter === 'Z') {
      if (!state.menus.length) this.asking = true
      return
    }
    if (this.asking && letter && /^[a-zA-Z]$/.test(letter)) this.chosen = { letter }
    this.asking = false
  }

  /**
   * The spell crawl just refused for want of a target, to offer casting it
   * anyway, or null. `name` comes only from the cast menu's row.
   */
  refused(state: GameState): { letter: string; name?: string } | null {
    const last = state.messages.lines.at(-1)
    if (!last || last === this.offered || !this.chosen) return null
    if (!formattedStringToText(last.text).includes('Use Z to cast anyway')) return null
    this.offered = last
    return this.chosen
  }
}

/** The letter a key message types, if it types one. */
function keyLetter(msg: ClientMessage): string | null {
  if (msg.msg === 'input' && typeof msg.text === 'string' && msg.text.length === 1) return msg.text
  if (msg.msg === 'key' && typeof msg.keycode === 'number' && msg.keycode >= 65 && msg.keycode <= 122) return String.fromCharCode(msg.keycode)
  return null
}

function rowFor(menu: MenuState, letter: string): number {
  const code = letter.charCodeAt(0)
  return menu.items.findIndex((it) => it?.hotkeys?.[0] === code)
}

/** The spell's name off its row ("a - Shatter     Earth  ..."): the words after the letter, up to the columns. */
function spellName(menu: MenuState, row: number): string | undefined {
  const text = formattedStringToText(menu.items[row]?.text ?? '')
  const m = /^\s*\w\s*[-+]\s*(.+?)(?:\s{2,}|$)/.exec(text)
  return m?.[1]
}
