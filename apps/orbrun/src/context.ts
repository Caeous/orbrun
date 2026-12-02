import { MouseMode, UiState, floorItemsLabel, formattedStringToSpans, formattedStringToText, isStationaryItemName, topMenu, topPopup, type GameState, type InvItem, type MenuState, type Monster, type PlayerState } from '@orbrun/webtiles'
import { cellAhead, cellUnder, billboardsAt, getCell, isThreat, monstersInView, type Camera, type Feature, type Scene, type SceneCell } from '@orbrun/scene'
import type { FocusInfo } from './focus'
import { quiverLine } from './grid/stats'
import { neighbour, packStrip } from './pack-tabs'
import { actionNeighbour, actionTab, actionTabOf, type ActionTabId } from './action-tabs'

export type Mode =
  | 'command'
  /** inputMode MACRO: the server is capturing a macro, keys go through raw */
  | 'macro'
  | 'more'
  | 'menu'
  | 'popup'
  | 'newgame'
  | 'targeting'
  | 'levelmap'
  | 'text'
  | 'yesno'
  | 'prompt'
  | 'crt'
  | 'dialog'
  | 'lobby'
  | 'spectating'
  | 'ended'

export type Layer = 'micro' | 'macro' | 'info'

type Target =
  | { kind: 'none'; label: string }
  | { kind: 'monster'; monster: Monster; hostile: boolean; label: string }
  /** `items`: things also lie on this cell, named as the server did, colour tags and all (A's hold picks them up when the feature takes the tap) */
  | { kind: 'feature'; feature: Feature; label: string; items?: string }
  | { kind: 'item'; label: string }
  | { kind: 'wall'; label: string }
  | { kind: 'door-closed'; label: string }
  | { kind: 'unknown'; label: string }
  | { kind: 'cloud'; label: string }

export interface ParsedPrompt {
  text: string
  /**
   * `held`: what the letter holds now, in the server's words (a letter picker over the inventory).
   * `colour`: the terminal colour the message pane painted the option's word in, for an option
   * read off the log (`(S)trength`, `Shout!`), so a chip naming it wears the same; absent for an
   * answer of our own (Yes, a bare letter).
   */
  options: { hotkey: string; label: string; held?: string; colour?: number }[]
  yesno: boolean
  /** the answer crawl's own Enter gives (a yes/no's default), when it has one */
  default?: string
  /**
   * A letter picker: the prompt wants one letter, and the options are every
   * inventory letter (adjust.cc `adjust_item`, `_adjust_spell`,
   * `_adjust_ability`: "Adjust to which letter?", read with `get_ch`, which
   * is `MOUSE_MODE_PROMPT` (macro.cc), or `prompt_invent_item` with
   * `manual_list`, which prints no menu). `item`: the inventory's letters,
   * so each option can say what it holds; `spell` and `ability`: the server
   * sends no list, the letters stand bare.
   */
  letters?: 'item' | 'spell' | 'ability'
  /** the letter being moved, named on the line before the prompt ("c - a +0 dagger (weapon)"): the cursor starts there */
  from?: string
  /**
   * Escape means something to this prompt: a yes/no takes it as its default
   * answer (prompt.cc `yesno`), a choice prompt cancels. False only for the
   * stat-gain prompt, whose loop ignores Escape and Enter outright
   * (player-stats.cc `attribute_increase`: `CASE_ESCAPE ... break`).
   */
  cancel: boolean
}

/**
 * A key the screen prints beside its words (Context.switches): the button's
 * caption as printed (`label`: "(q)uaff", "[!] read|quaff|evoke"), so it reads
 * as one of the screen's options, the words alone (`word`) for its picture,
 * the item a describe popup is of, for the verbs that use it, and the key and
 * words in the screen's colours (`keyHtml`, `wordHtml`) where it has them.
 */
export interface Switch {
  key: string
  label: string
  word: string
  item?: InvItem['tile']
  /** the bracketed key and the words as the screen draws them, in its colours (html, `fgN` spans), where it is drawn as text */
  keyHtml?: string
  wordHtml?: string
}

export interface MenuContext {
  menu: MenuState
  hoverable: number[]
  arrowsSelect: boolean
  multiselect: boolean
  wrap: boolean
  /** the menu filters on Ctrl-F (MF_ALLOW_FILTER) */
  filter: boolean
  /** two or more sections, headed by their titles: the bumpers jump between them (menu.cc `cycle_headers`) */
  sections: boolean
  /** some row is marked: Enter would take something (a multiselect's accept does nothing with none) */
  anyMarked: boolean
  /** the key the menu's own help is on, when it names one ("_ for help"); absent, it has none */
  helpKey?: string
  /**
   * The travel menu's other list, as its title names it (travel.cc
   * `TravelPromptMenu::refresh_prompt`: "_ - list branches" from the altars,
   * "* - list waypoints" and back); absent where it names none
   */
  listSwitch?: { key: string; label: string }
  /** a row picked takes effect at once (the known-items menu's autopickup): nothing is marked, nothing accepted */
  togglesAtOnce?: boolean
  /** the pack's pages as tabs (pack-tabs.ts): the page up (its id), and the labels of the ones the bumpers turn to, when there is another page to turn to */
  pack?: { current?: string; prev?: string; next?: string }
  /** one of X's actions as tabs (action-tabs.ts): the tab up, and the labels of the ones the bumpers turn to */
  actions?: { current: ActionTabId; prev: string; next: string }
  /** the shop menu (tag `shop`): what its letters, `$` and Enter do right now */
  shop?: ShopContext
}

/**
 * The shop (`ShopMenu`, shopping.cc) read from what the server prints. Its
 * `more` line carries the action mode (`[!] <white>buy<lightgrey>|examine items`, absent
 * when the shop will not sell), and each row starts with its letter and a
 * state sign: `+` marked for purchase, `$` on the shopping list, `-` neither.
 */
export interface ShopContext {
  /** the shop sells to us; a view-only shop (no gold, spectating) only examines */
  canBuy: boolean
  /** what a letter does: mark the row for purchase, or describe it */
  mode: 'buy' | 'examine'
  hoveredMarked: boolean
  hoveredListed: boolean
  anyMarked: boolean
  anyListed: boolean
  /** the order `/` sorts by, as the footer names it in `[/] sort (type)`; absent when the line was not printed */
  sortOrder?: string
}

export interface Context {
  mode: Mode
  layer: Layer
  /** The server's description of the action fired by LT; absent when nothing is quivered. */
  readiedAction?: string
  /** the quivered item's tile (`quiver_item` in `inv`), for the touch bar's Fire; absent for a spell or an ability */
  readiedTile?: InvItem['tile']
  ahead: Target
  under: Target
  prompt?: ParsedPrompt
  menu?: MenuContext
  popupType?: string
  /** Actions the top popup offers (describe-item verbs, pane switches), in pad order. Filled by the app from the overlays. */
  popupActions?: { key: string; label: string }[]
  /**
   * The keys the top menu or popup prints beside their words, a touch button
   * each (bindings.ts `touchLabels`): a menu's more line (`[!] read|quaff|evoke`),
   * a describe popup's verbs (`(d)rop`) and its pane switch. Filled by the app from the overlays.
   */
  switches?: Switch[]
  /**
   * The focus layer's cursor over the top overlay (popup, prompt, CRT screen,
   * dialog): what A and B would do. Filled by the app from the overlays; absent
   * when the screen offers nothing to focus, so the bindings fall back to raw keys.
   */
  focus?: FocusInfo
  hostilesInView: number
  /** HP or MP below its maximum: resting would do something, so the bar offers wait/rest when nothing is in view. */
  injured?: boolean
  /** The primary attack (`v`) reaches past the cell ahead (`reaches`), so the bar offers RB's hold when a hostile is in view. */
  reaches?: boolean
  /** Autofight would only say why not (`autofightRefused`), so the touch bar dims Fight. */
  fightRefused?: boolean
  /** Explore would only say again that there is nowhere left to go (warnings.ts `ExploreDone`), so the touch bar dims Explore. Filled by the app. */
  exploreDone?: boolean
  /**
   * Targeting: what the server's cursor rests on (`cursors[0]`, the cell it
   * named in its last `cursor` message), so the bar can say what A will
   * describe. On the player's own cell with nothing there, "here".
   */
  cursor?: Target
  /**
   * The targeting is the look mode `x` opened (runner `examining`): the
   * server reports targeting alone, and the runner pairs it with the `x` it
   * sent. Filled by the app. A then describes the cell rather than selecting it.
   */
  examining?: boolean
  /** the crt screen's tag (`skills`) when a CRT text screen is up, in menu or crt mode */
  crtTag?: string
  /** the text prompt's tag (`skill_target`) in text mode */
  textTag?: string
  /** the pane's `--more--` row as printed (the server's `more_text` when it sent one), in more mode */
  moreText?: string
  /**
   * The top overlay has more than fits: a list longer than its box, text
   * taller than its popup. The bumpers page only then. Filled by the app from
   * the overlays, which measure it.
   */
  pageable?: boolean
  /** monsters in view, of any attitude: what look mode's `+` and `-` cycle */
  monstersInView: number
  /** an aim that can change what it throws: crawl's hint names `Q - select action` (a fire, not a spell) */
  aimQuiver?: boolean
  /**
   * An aim the primary attack opened (`v`, quiver.cc `melee_action::trigger`):
   * the verb of its top line, `Reach: a) +0 spear` (`melee_action::quiver_verb`:
   * reach, cleave, hit, punch or a form's), so the bar says what A will do.
   */
  aimVerb?: string
  /** the level map's cursor stands where the player does: travelling there, or finding them, is nowhere to go */
  mapCursorHome?: boolean
  /** the level map's cursor stands on the centre of a travel exclusion: the map's Exclude takes it off */
  mapCursorExcluded?: boolean
  /**
   * On an exclusion's centre, what it is: `wide` reaches past its cell (Exclude shrinks it to the one tile),
   * `tile` is that cell alone and `gate` a door's (Exclude takes either off). The server sends no radius:
   * an excluded neighbour is the sign of a wide one.
   */
  mapCursorExclusion?: 'wide' | 'tile' | 'gate'
  /** some travel exclusion is marked on the level the map shows: on the player, Exclude clears them all */
  levelExcluded?: boolean
  /**
   * Character creation's way back, as the screen offers it (newgame.cc): the
   * weapon screen's "return to character choice" on Backspace, or a species or
   * background screen's "Space - Change species" once the other is chosen,
   * which starts the pair over. Absent on the first screen: nothing to go back to.
   */
  newgameBack?: number
}

/** the message pane's untagged text is the page's white (styles.css `.messages`) */
export const LOG_DEFAULT_COLOUR = 15

/**
 * The colour the message pane paints the character at `at` of a log line's
 * plain text (`formattedStringToText`) in: the innermost tag over it, else
 * the pane's white. A prompt's option is one word in one colour, so the
 * colour at its first character is the word's.
 */
export function logColourAt(formatted: string, at: number): number {
  let n = 0
  for (const s of formattedStringToSpans(formatted)) {
    n += s.text.length
    if (at < n) return s.fg ?? LOG_DEFAULT_COLOUR
  }
  return LOG_DEFAULT_COLOUR
}

/** Modes whose top overlay is driven by the focus layer rather than by mode-specific keys. */
export function isFocusMode(ctx: Context): boolean {
  switch (ctx.mode) {
    case 'popup':
    case 'newgame':
    case 'crt':
    case 'yesno':
    case 'prompt':
    case 'dialog':
    case 'ended':
      return true
    case 'menu':
      // a crt menu (the skills screen) has no server hover: the focus layer's cursor is the only one
      return ctx.menu?.menu.type === 'crt'
    default:
      return false
  }
}

export function deriveMode(state: GameState): Mode {
  if (state.phase === 'lobby') return 'lobby'
  if (state.phase === 'ended') return 'ended'
  if (state.phase === 'watching') return 'spectating'
  if (state.messages.more) return 'more'
  if (state.textInput) return 'text'
  if (state.dialog) return 'dialog'
  if (state.inputMode === MouseMode.MORE) return 'more'
  // prompt.cc `yesno`, however crawl asks it: in the message pane, in a menu's footer (the shop's
  // purchase), or as its own Yes/No menu (tag `prompt`, which `prompt_menu`, on for every browser,
  // makes of every yes/no). One card answers them all (overlays.ts updatePrompt)
  if (state.inputMode === MouseMode.YESNO) return 'yesno'
  // an overlay a `ui_cutoff` hid is not up: the ctrl-f results stay on crawl's stack while the level map
  // they open shows (stash.cc `on_single_selection` → `show_map`), and menu.js ignores keys for a hidden menu
  const popup = topPopup(state)
  if (popup && !popup.hidden) return popup.type === 'newgame-choice' ? 'newgame' : 'popup'
  if (state.menus.some((m) => !m.hidden)) return 'menu'
  if (state.uiState === UiState.CRT) return 'crt'
  if (state.uiState === UiState.VIEW_MAP) return 'levelmap'
  if (state.inputMode === MouseMode.PROMPT) return 'prompt'
  if (state.inputMode === MouseMode.TARGET || state.inputMode === MouseMode.TARGET_DIR || state.inputMode === MouseMode.TARGET_PATH) return 'targeting'
  if (state.inputMode === MouseMode.MACRO) return 'macro'
  if (state.inputMode === MouseMode.NORMAL && rawKeyPrompt(state)) return 'prompt'
  // COMMAND while the server waits for a command, NORMAL while it processes one (both appear every turn in play)
  return 'command'
}

/**
 * A prompt read with a bare `getch_ck`, outside any `mouse_control`: the
 * faded altar (god-prayer.cc `_prompt_ecu_worship`, "This altar belongs to
 * (a) Trog, (b) Okawaru or (c) ..."). The server never leaves NORMAL for it,
 * the mode every command runs in, unlike `getchm` / `get_ch` prompts, which
 * are `MOUSE_MODE_PROMPT` (macro.cc). What tells it apart from a command
 * still running: its prompt-channel line is the last thing printed, and
 * nothing else has changed the mode since. The letters must reach it raw
 * (the official client sends every key raw; Orbrun's facing-relative
 * rewrite of `b` would hand it another compass letter, `n` cancelling and
 * `y` converting), so it is a prompt, not command mode. A prompt line
 * printed before the last mode that read a key (`readTo`) was that mode's,
 * and is answered: an aim's "Aim: a goblin" stays last while crawl leaves
 * the targeter for NORMAL to run the cast.
 */
function rawKeyPrompt(state: GameState): boolean {
  const lines = state.messages.lines
  const last = lines[lines.length - 1]
  return last !== undefined && last.channel === CH_PROMPT && lines.length > state.messages.readTo
}

/**
 * What a cell is, for the contextual action. Items on a cell ahead are its
 * item billboard, labelled by what its tile shows ("dagger", "scroll of
 * identify": scene-webtiles `itemTileName`; the map sends no name), or
 * "items" when the tile has no name; under the player
 * there is none (the server draws the player over them and flags nothing,
 * `itemsUnderfoot`), so `itemsHere` is the server's word that a pile lies
 * underfoot, in its words and colours (`floorItemsLabel`: "a +0 halberd",
 * "[[ ((", the message log's own line for the square, colour tags kept).
 * A corpse ahead is no item to take: `g` refuses it (items.cc
 * `pickup_single_item`, `isStationaryItemName`), and as corpses sink under
 * whatever else lies on the cell (items.cc `move_item_to_grid`,
 * `link_items`: a stationary item links below the movable ones) a corpse
 * tile on top means the pile holds nothing else. The billboard is still
 * drawn; only the prompt goes.
 */
function targetFor(scene: Scene, cell: SceneCell | undefined, isUnder: boolean, itemsHere: string | null = null): Target {
  if (!cell || cell.kind === 'unknown') return { kind: 'unknown', label: 'unexplored' }
  const bbs = billboardsAt(scene, cell.x, cell.y)
  const mon = bbs.find((b) => b.kind === 'monster' && b.ref)
  if (mon && !isUnder) {
    const m = mon.ref as Monster
    // hostile means worth swinging at: a plant ahead is not an attack prompt, X autofights past it
    return { kind: 'monster', monster: m, hostile: isThreat(mon), label: m.name }
  }
  if (cell.kind === 'door') return { kind: 'door-closed', label: cell.label || 'closed door' }
  if (cell.kind === 'wall') return { kind: 'wall', label: cell.label || 'wall' }
  const pile = bbs.find((b) => b.kind === 'item' && !(b.name && isStationaryItemName(b.name)))
  const item = (isUnder && itemsHere) || (pile ? pile.name || 'items' : null)
  if (cell.feature && cell.feature.type !== 'other') {
    const t: Target = { kind: 'feature', feature: cell.feature, label: cell.label || cell.feature.type }
    if (item) t.items = item
    return t
  }
  if (item) return { kind: 'item', label: item }
  if (bbs.find((b) => b.kind === 'cloud')) return { kind: 'cloud', label: 'cloud' }
  if (cell.feature) return { kind: 'feature', feature: cell.feature, label: cell.label || 'feature' }
  return { kind: 'none', label: cell.label || 'floor' }
}

const HOTKEY_RE = /\(([A-Za-z0-9?*!.,])\)/g

/** items.cc `pickup`: "Pick up X? ((y)es/(n)o/(a)ll/(m)enu/*?g,/q)" reads its own keys, lowercase, under MOUSE_MODE_YESNO */
const PICKUP_YESNO_RE = /\(y\)es\/\(n\)o/
/** prompt.cc `yesno`: what it prints after a wrong key; the question is the line before */
const YESNO_NAG_RE = /\[Y\]es or \[N\]o(, or \[A\]lways)? only, please\.$/

/** adjust.cc: the second prompt of `=`, for every kind; only the item one adds prompt_invent_item's "(? for menu, Esc to quit)" */
const LETTER_RE = /^Adjust to which letter\?/
/** adjust.cc `_adjust_spell`, `_adjust_ability`: the first prompt names the kind; the item one is a menu title and never a message */
const LETTER_KIND_RE = /^Adjust which (spell|ability)\?/
/** the line before the letter prompt: the thing being moved, as `mprf_nocap("%c - %s")` or `DESC_INVENTORY_EQUIP` print it */
const LETTER_FROM_RE = /^([A-Za-z]) - /

/** mpr.h `msg_channel_type`: the channel a prompt is printed on (MSGCH_PROMPT), one after MSGCH_FRIEND_ACTION */
const CH_PROMPT = 2
/**
 * A choice spelled `k - what it does`, on the prompt line's own parenthesis
 * (travel.cc `add_waypoint` "(0-9, D - delete waypoint)", dgn-overview.cc
 * `_prompt_annotate_branch` "(. - D:3, ? - help, ! - show branch list)") or
 * on the lines printed after it (shout.cc `_issue_orders_prompt`: " t -
 * Shout!", "r - Retreat!             s - Stop attacking."). The key is one
 * character; a label runs to the next comma or parenthesis, or to a gap of
 * two spaces where two share a line. One parenthesis closing the label is
 * passed over and left out of it: an item named as the inventory names it
 * ends in its state (item-use.cc `_item_swap_prompt`: "< or c - a ring of
 * protection from fire (worn)").
 */
const KEYED_RE = /(?:^|[\s(,])([A-Za-z0-9!?*.<>_^~&%/#:]|Tab\/Enter|Enter|Tab) - ([^,()]+?)(?: \([^()]*\))?(?=\s{2,}|[,)]|\s*$)/g
/** the named keys a prompt spells out, as the key to send: Tab and Enter are not text, so the card sends them as keys */
const NAMED_KEYS: Record<string, string> = { 'Tab/Enter': '\t', Tab: '\t', Enter: '\r' }
/** a digit range on the prompt line: "(0-9, ..." */
const DIGITS_RE = /\((\d)-(\d)[,)]/
/**
 * A list of choices as `(K) Name`: the branches printed after the annotate
 * prompt (dgn-overview.cc `_show_dungeon_overview`: "(D) Dungeon        (T)
 * Temple"), or a menu shown in the message pane before its prompt
 * (prompt.cc `PromptMenu::show_in_msgpane`, `_prompt_text`: the travel
 * menu `G` prints its branches this way on the prompt channel, then "Where
 * to? (Tab/Enter - D:3, ? - help) ", and reads one key).
 */
const LISTED_RE = /\(([A-Za-z0-9])\) (\S+)/g
/** Whether a line lists `(K) Name` choices; LISTED_RE is global, so each test starts from the line's beginning */
const listsChoices = (text: string) => {
  LISTED_RE.lastIndex = 0
  return LISTED_RE.test(text)
}
/** god-prayer.cc `_prompt_ecu_worship`: the faded altar's prompt, whose gods are listed on its own line */
const ECU_ALTAR_RE = /^This altar belongs to /
/**
 * A choice spelled `  [k] what it is` on a plain line of its own, printed
 * just before the prompt: god-abil.cc `gozag_potion_petition` lists its
 * three offers so ("  [a] - 400 gold - heal wounds, haste") over "Purchase
 * which effect?", `_gozag_choose_shop` its merchants ("  [a]   973 gold -
 * Cranius' Magic Scroll Boutique") over "Fund which merchant?".
 */
const BRACKETED_RE = /^\s*\[([A-Za-z0-9])\]\s+(?:-\s+)?(.+)$/
/**
 * A message-pane menu whose rows are whole prompt-channel lines `k - label`,
 * under a question on the line above them: decks.cc `draw_three` ("You
 * draw... (choose one card, ? for their descriptions)", "a - Velocity").
 */
const ROW_RE = /^\s*([A-Za-z0-9]) - (.+)$/
/** `draw_three`'s question: `?` describes the cards */
const DRAW_THREE_RE = /^You draw\.\.\. \(choose one card, \? for their descriptions\)/
/** A choice spelled `k) label` on the prompt line: god-abil.cc `_hepliaklqana_choose_gender` "Was Ancestor a) male, b) female, or c) neither?" */
const PAREN_KEY_RE = /(?:^|\s)([a-z])\) ([^\s,?]+)/g
/**
 * Prompts that read a key until it is one of their choices, Esc only
 * printing them again: god-abil.cc `gozag_potion_petition` and
 * `_gozag_choose_shop`, decks.cc `draw_three` (whose Esc is "Huh?").
 */
const NO_CANCEL_RE = /^(Purchase which effect\?|Fund which merchant\?|You draw\.\.\. )/

/**
 * A prompt whose choices are not on its line as `(k)ey` words: they are
 * spelled `k - label` in its parenthesis or on the lines after it, or
 * listed as `(K) Name` there, or on the prompt-channel lines just before it
 * (a message-pane menu). The prompt is the last prompt-channel line near
 * the end of the log; Esc is the layer's own Cancel and is not a chip.
 */
function listedPrompt(lines: { text: string; channel?: number }[]): ParsedPrompt | undefined {
  let at = -1
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 8; i--) {
    if (lines[i].channel === CH_PROMPT) {
      at = i
      break
    }
  }
  if (at < 0) return undefined
  // a menu of whole `k - label` prompt-channel rows: the question is the line above them
  let rows = at + 1
  while (rows > 0 && lines[rows - 1].channel === CH_PROMPT && ROW_RE.test(formattedStringToText(lines[rows - 1].text))) rows--
  let text = formattedStringToText(lines[rows <= at && rows > 0 ? rows - 1 : at].text)
  // a prompt line that is only its hint ("(? for menu, Esc to cancel)") asks nothing: the question is the line above
  if (/^\(.*\)$/.test(text.trim()) && lines[at - 1]?.channel === CH_PROMPT) text = formattedStringToText(lines[at - 1].text)
  const options: ParsedPrompt['options'] = []
  const add = (hotkey: string, label: string, colour?: number) => {
    hotkey = NAMED_KEYS[hotkey] ?? hotkey
    if (options.some((o) => o.hotkey === hotkey)) return
    label = label.trim().replace(/[.,]+$/, '')
    const o: ParsedPrompt['options'][number] = { hotkey, label: label ? label[0].toUpperCase() + label.slice(1) : hotkey }
    if (colour !== undefined) o.colour = colour
    options.push(o)
  }
  // the label is the match's tail (the lookahead takes nothing), so its colour is the log's at that offset
  const keyed = (line: string) => {
    const t = formattedStringToText(line)
    let m: RegExpExecArray | null
    KEYED_RE.lastIndex = 0
    while ((m = KEYED_RE.exec(t))) add(m[1], m[2], logColourAt(line, m.index + m[0].length - m[2].length))
  }
  const listed = (line: string): boolean => {
    const t = formattedStringToText(line)
    let m: RegExpExecArray | null
    let any = false
    LISTED_RE.lastIndex = 0
    while ((m = LISTED_RE.exec(t))) {
      add(m[1], m[2], logColourAt(line, m.index + m[0].length - m[2].length))
      any = true
    }
    return any
  }
  // a menu in the message pane: its rows are the prompt-channel lines just before the prompt, in their order
  let first = at
  while (first > 0 && lines[first - 1].channel === CH_PROMPT && listsChoices(formattedStringToText(lines[first - 1].text))) first--
  for (let i = first; i < at; i++) listed(lines[i].text)
  for (let i = rows; i <= at; i++) {
    const m = ROW_RE.exec(formattedStringToText(lines[i].text))!
    add(m[1], m[2], logColourAt(lines[i].text, formattedStringToText(lines[i].text).length - m[2].length))
  }
  if (DRAW_THREE_RE.test(text)) add('?', 'Descriptions')
  // or on the plain lines just before it, one `[k]` choice each
  let bracketed = at
  while (bracketed > 0 && BRACKETED_RE.test(formattedStringToText(lines[bracketed - 1].text))) bracketed--
  for (let i = bracketed; i < at; i++) {
    const m = BRACKETED_RE.exec(formattedStringToText(lines[i].text))!
    add(m[1], m[2])
  }
  // or on the prompt line itself: the faded altar's "(a) Trog, (b) Okawaru or (c) Yredelemnul"
  listed(lines[at].text)
  PAREN_KEY_RE.lastIndex = 0
  for (let m: RegExpExecArray | null; (m = PAREN_KEY_RE.exec(formattedStringToText(lines[at].text))); ) add(m[1], m[2])
  // god-prayer.cc `_prompt_ecu_worship`: "press enter to convert or escape to cancel"; the letters describe
  if (ECU_ALTAR_RE.test(text)) add('Enter', 'Convert')
  const d = DIGITS_RE.exec(text)
  if (d) for (let n = Number(d[1]); n <= Number(d[2]); n++) add(String(n), String(n))
  keyed(lines[at].text)
  for (let i = at + 1; i < lines.length; i++) {
    keyed(lines[i].text)
    listed(lines[i].text)
  }
  if (!options.length) return undefined
  return { text, options, yesno: false, cancel: !NO_CANCEL_RE.test(text) }
}

/** Every inventory letter in slot order (invent.h `index_to_letter`): a-z, then A-Z. */
const INVENTORY_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/**
 * The letter picker for a prompt that wants one letter. Each option is a
 * letter; over the inventory it also says what the letter holds now
 * (`state.player.inv`, keyed by slot: a-z are 0-25, A-Z 26-51), so the card
 * can name it as the cursor passes. `lines` is the log, `i` the prompt's
 * line: the lines before it say what kind of letter this is and which one
 * is moving.
 */
function letterPrompt(state: GameState, lines: { text: string }[], i: number, text: string): ParsedPrompt {
  let kind: ParsedPrompt['letters'] = text.includes('for menu') ? 'item' : undefined
  let from: string | undefined
  for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
    const t = formattedStringToText(lines[j].text)
    if (!from) {
      const f = LETTER_FROM_RE.exec(t)
      if (f) from = f[1]
    }
    const k = LETTER_KIND_RE.exec(t)
    if (k) {
      if (!kind) kind = k[1] as 'spell' | 'ability'
      break
    }
  }
  kind ??= 'item'
  const options: ParsedPrompt['options'] = []
  for (let slot = 0; slot < INVENTORY_LETTERS.length; slot++) {
    const ch = INVENTORY_LETTERS[slot]
    const o: ParsedPrompt['options'][number] = { hotkey: ch, label: ch }
    const held = kind === 'item' ? state.player.inv[slot]?.name : undefined
    if (held) o.held = held
    options.push(o)
  }
  return { text, options, yesno: false, cancel: true, letters: kind, from }
}

/** player-stats.cc `attribute_increase`: the prompt is uppercase unless `easy_confirm = all`. */
const STAT_GAIN_RE = /^Increase \([Ss]\)trength, \([Ii]\)ntelligence, or \([Dd]\)exterity\?/

/**
 * When a choice prompt is nothing but its options ("Increase (S)trength,
 * (I)ntelligence, or (D)exterity?"), the answer chips are the question, and
 * printing it over them says everything twice. This returns what is left of
 * the text once the option words, the punctuation and the "or"/"and" between
 * them go: at most one word, the verb the chips complete ("Increase"), or ""
 * when nothing is. Null when more remains, so the text still asks something
 * the chips alone do not and the card must print it.
 */
export function promptLead(text: string): string | null {
  const rest = text
    .replace(/\S*\([A-Za-z0-9?*!.,]\)\S*/g, ' ')
    .replace(/[,.?!:;]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !/^(or|and)$/i.test(w))
  return rest.length <= 1 ? rest.join('') : null
}

/**
 * Parse hotkeys from the latest prompt-channel message. Only when the server
 * says a prompt is up (inputMode YESNO or PROMPT): message text alone never
 * makes a prompt, so in command mode nothing here can turn A into `y`.
 * Only the prompt line itself: what the command printed before it (the
 * level-up over the stat-gain prompt) stays in the message log, where the
 * player already reads it. A prompt line with no `(k)ey` words may still
 * spell its choices another way (`listedPrompt`), or want a bare letter
 * (`letterPrompt`).
 */
/** A yes/no's own default, spelled in its question: `(y/N)` is No, `(Y/n)` Yes. */
const YESNO_DEFAULT_RE = /\((?:(Y)\/n|y\/(N))\)/

/**
 * A yes/no crawl asks with a menu of its own: tag `prompt`, the question in
 * its title, Yes / No (and Always) rows with their hotkeys (`Y` and `y`), the
 * hover on the default (prompt.cc `yesno` with `prompt_menu`); or a question
 * in the footer of the menu that is up (`yesno(nullptr)`: the shop's
 * "Purchase items for 40 gold? (y/N)"), which the message log never shows.
 */
function menuYesno(menu: MenuState): ParsedPrompt | undefined {
  if (menu.tag === 'prompt') {
    const options: ParsedPrompt['options'] = []
    let dflt: string | undefined
    menu.items.forEach((it, i) => {
      const hk = it?.hotkeys?.[0]
      if (hk === undefined) return
      const k = String.fromCharCode(hk)
      options.push({ hotkey: k, label: formattedStringToText(it!.text ?? '').replace(/^\s*\S\s+-\s+/, '').trim() || k })
      if (i === menu.last_hovered) dflt = k
    })
    if (!options.length) return undefined
    const p: ParsedPrompt = { text: formattedStringToText(menu.title?.text ?? '').trim(), options, yesno: true, cancel: true }
    if (dflt) p.default = dflt
    return p
  }
  const text = formattedStringToText(menu.more ?? '').trim()
  const d = YESNO_DEFAULT_RE.exec(text)
  if (!d) return undefined
  return { text, options: [{ hotkey: 'Y', label: 'Yes' }, { hotkey: 'N', label: 'No' }], yesno: true, cancel: true, default: d[1] ? 'Y' : 'N' }
}

function parsePrompt(state: GameState): ParsedPrompt | undefined {
  const yesnoMode = state.inputMode === MouseMode.YESNO
  const menu = topMenu(state)
  if (yesnoMode && menu) {
    const p = menuYesno(menu)
    if (p) return p
  }
  const promptMode = state.inputMode === MouseMode.PROMPT || (state.inputMode === MouseMode.NORMAL && rawKeyPrompt(state))
  if (!yesnoMode && !promptMode) return undefined
  const lines = state.messages.lines
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i--) {
    const l = lines[i]
    // a `(D) Dungeon` list printed around a prompt is not the prompt (recorded lines carry the channel; hand-made ones may not)
    if (l.channel !== undefined && l.channel !== CH_PROMPT) continue
    const text = formattedStringToText(l.text)
    if (listsChoices(text)) continue
    const options: ParsedPrompt['options'] = []
    // prompt.cc `yesno` prints the question bare (no "(y/n)"), and a call that
    // passes allow_lowercase false (leaving the Dungeon: main.cc) takes only an
    // uppercase Y; uppercase is right for every call, so the answers are Y and N.
    // Pickup's prompt is not `yesno` and takes only lowercase.
    if (yesnoMode && !YESNO_NAG_RE.test(text)) {
      if (PICKUP_YESNO_RE.test(text)) options.push({ hotkey: 'y', label: 'Yes' }, { hotkey: 'n', label: 'No' })
      else options.push({ hotkey: 'Y', label: 'Yes' }, { hotkey: 'N', label: 'No' })
      const p: ParsedPrompt = { text, options, yesno: true, cancel: true }
      const d = YESNO_DEFAULT_RE.exec(text)
      if (d) p.default = d[1] ? 'Y' : 'N'
      return p
    }
    if (!promptMode) continue
    if (LETTER_RE.test(text)) return letterPrompt(state, lines, i, text)
    let m: RegExpExecArray | null
    HOTKEY_RE.lastIndex = 0
    while ((m = HOTKEY_RE.exec(text))) {
      // label: the word containing the hotkey, parens and all, so a chip reads
      // exactly as the prompt does in the message log ("(S)trength"); only the
      // punctuation separating the options goes
      const start = text.lastIndexOf(' ', m.index) + 1
      let end = text.indexOf(' ', m.index)
      if (end < 0) end = text.length
      const label = text.slice(start, end).replace(/[,.?!:;]+$/, '')
      options.push({ hotkey: m[1], label: label || m[1], colour: logColourAt(l.text, start) })
    }
    if (options.length) return { text, options, yesno: false, cancel: !STAT_GAIN_RE.test(text) }
  }
  if (promptMode) return listedPrompt(lines)
  // a yes/no whose question the log does not show still has its two answers
  return yesnoMode ? { ...DEFAULT_YESNO, options: DEFAULT_YESNO.options.slice() } : undefined
}

/** A yes/no's answers when nothing names them: prompt.cc `yesno` takes Y and N, whatever the rc (uppercase always counts). */
export const DEFAULT_YESNO: ParsedPrompt = { text: '', options: [{ hotkey: 'Y', label: 'Yes' }, { hotkey: 'N', label: 'No' }], yesno: true, cancel: true }

const MARKED_RE = /^\s*\S\s[+#]\s/

/**
 * The known-items menu, `\\` (invent.cc `KnownMenu`, tag `inventory` like the
 * pack's): picking a row toggles its autopickup there and then, and its `+`
 * says autopickup is on, not that the row is marked. There is nothing to
 * accept, select all or describe.
 */
const KNOWN_ITEMS_RE = /^Recognised items\./

/** The help a menu offers, as its title or footer names the key: "(_ for help)", "[?] help"; none named, none sent. */
const MENU_HELP_RE = /\(([_?]) for help\)|\[<?\w*>?\s*([_?])\s*<?\/?\w*>?\]\s*help/

/** The travel menu's switch to another list, as its title prints it: "(_ - list branches, ? - help)". */
const TRAVEL_LIST_RE = /([_*]) - (list \w+)/

function menuContext(state: GameState): MenuContext | undefined {
  const menu = topMenu(state)
  if (!menu) return undefined
  const arrowsSelect = !!(menu.flags & 0x40000)
  const hoverable: number[] = []
  for (let i = 0; i < menu.items.length; i++) {
    const it = menu.items[i]
    if (!it) continue
    if ((it.level ?? 2) === 2 && (menu.tag === 'use_item' || (it.hotkeys && it.hotkeys.length) || arrowsSelect)) hoverable.push(i)
  }
  let blocks = 0
  for (let i = 0; i < menu.items.length; i++) if ((menu.items[i]?.level ?? 2) < 2 && (i === 0 || (menu.items[i - 1]?.level ?? 2) >= 2)) blocks++
  // a marked row says so between its letter and its text: `a + club`, `a # 3 darts` for some of a stack (menu.cc
  // MenuEntry::get_text); `q` is what the row holds, not what is marked
  const known = KNOWN_ITEMS_RE.test(formattedStringToText(menu.title?.text ?? ''))
  const anyMarked = !known && menu.items.some((it) => !!it && MARKED_RE.test(formattedStringToText(it.text ?? '')))
  const help = MENU_HELP_RE.exec(formattedStringToText((menu.title?.text ?? '') + '\n' + (menu.more ?? '') + '\n' + (menu.alt_more ?? '')))
  const ctx: MenuContext = { menu, hoverable, arrowsSelect, multiselect: !!(menu.flags & 0x0004), wrap: !!(menu.flags & 0x0080), filter: !!(menu.flags & 0x0100), sections: blocks >= 2, anyMarked }
  if (help) ctx.helpKey = help[1] ?? help[2]
  const list = menu.tag === 'travel' ? TRAVEL_LIST_RE.exec(formattedStringToText(menu.title?.text ?? '')) : null
  if (list) ctx.listSwitch = { key: list[1], label: list[2] }
  if (known) ctx.togglesAtOnce = true
  if (menu.tag === 'shop') ctx.shop = shopContext(menu)
  const strip = packStrip(menu, state)
  if (strip) ctx.pack = { current: strip.tabs[strip.current]?.id, prev: strip.tabs[neighbour(strip, -1)]?.label, next: strip.tabs[neighbour(strip, 1)]?.label }
  const tab = actionTabOf(menu)
  if (tab) ctx.actions = { current: tab, prev: actionTab(actionNeighbour(tab, -1)).label, next: actionTab(actionNeighbour(tab, 1)).label }
  return ctx
}

/** A shop row's state sign, from the text `ShopEntry::get_text` prints: ` a + 30 gold   item`. */
const SHOP_ROW_RE = /^\s*[a-zA-Z]\s([+$-])\s/

/** The sort switch the more line prints: `[<w>/</w>] sort (type)`, the name being the current order. */
const SHOP_SORT_RE = /sort \(([^)]+)\)/

export function shopContext(menu: MenuState): ShopContext {
  const more = (menu.more || '') + '\n' + (menu.alt_more || '')
  // a live shop (crawl.dcss.io, 2026-09) prints `<white>buy<lightgrey>|examine items`; `<w>` is the same colour tag
  const buy = /<(?:w|white)>buy(?:<\/w>|<lightgrey>)\|examine/.test(more)
  const examine = /buy\|<(?:w|white)>examine/.test(more)
  const canBuy = buy || examine
  let anyMarked = false
  let anyListed = false
  let hoveredMarked = false
  let hoveredListed = false
  for (let i = 0; i < menu.items.length; i++) {
    const it = menu.items[i]
    if (!it) continue
    const m = SHOP_ROW_RE.exec(formattedStringToText(it.text || ''))
    if (!m) continue
    const marked = m[1] === '+'
    const listed = m[1] === '$'
    anyMarked ||= marked
    anyListed ||= listed
    if (i === menu.last_hovered) {
      hoveredMarked = marked
      hoveredListed = listed
    }
  }
  const sort = SHOP_SORT_RE.exec(more)
  const ctx: ShopContext = { canBuy, mode: buy ? 'buy' : 'examine', hoveredMarked, hoveredListed, anyMarked, anyListed }
  if (sort) ctx.sortOrder = sort[1]
  return ctx
}

/**
 * The quivered action as plain text, or undefined when there is none. The
 * server's `quiver_desc` is a formatted string (`<brown>Throw: <lightgreen>23
 * darts`) and an empty quiver is spelled out rather than blank: quiver.cc
 * `quiver_description` prints `<darkgrey>Nothing quivered</darkgrey>`.
 */
export function readiedAction(quiverDesc: string | undefined): string | undefined {
  const text = formattedStringToText(quiverLine(quiverDesc)).trim()
  return text && text !== 'Nothing quivered' ? text : undefined
}

/**
 * Whether the primary attack (`v`) reaches past the cell ahead, as
 * player.cc `reach_range` counts it: a polearm in either hand (item-prop.cc
 * `weapon_reach`: the Polearms skill, the Lochaber axe, Rift), or the
 * `Reach+` light (DUR_REACH). The server sends neither the reach nor the
 * weapon's skill, and `sub_type` numbers move between versions, so the
 * weapon goes by its name. A name this misses only costs the hint: RB's hold
 * is there all the same, and autofight reaches on its own.
 */
const REACH_WEAPON = /\b(spears?|tridents?|trishulas?|halberds?|glaives?|bardiches?|scythes?|partisans?|lances?|Lochaber axe|Rift)\b/i

export function reaches(p: Pick<PlayerState, 'inv' | 'weapon_index' | 'offhand_index' | 'status'>): boolean {
  const named = (i: number) => i >= 0 && REACH_WEAPON.test(p.inv[i]?.name ?? '')
  return named(p.weapon_index) || named(p.offhand_index) || p.status.some((s) => s.light === 'Reach+')
}

/** The new-game screen's own button back (`Context.newgameBack`): Backspace's, or a Space that changes the other choice. */
function newgameBack(d: Record<string, unknown> | undefined): number | undefined {
  // a species or background button has one `label`; the weapon screen's rows have `labels`, a column each
  const sub = (d?.['sub-items'] as { buttons?: { hotkey?: number; label?: string; labels?: string[] }[] } | undefined)?.buttons ?? []
  const said = (b: { label?: string; labels?: string[] }) => formattedStringToText([b.label ?? '', ...(b.labels ?? [])].join(' '))
  if (sub.some((b) => b.hotkey === 8)) return 8
  if (sub.some((b) => b.hotkey === 32 && /Space - Change /.test(said(b)))) return 32
  return undefined
}

/** autofight.lua's AUTOFIGHT_STOP as it ships: the rc's `autofight_stop` moves it, and the server never says to what */
const AUTOFIGHT_STOP = 50

/**
 * Whether Tab would only print why it will not fight (autofight.lua
 * `autofight_check_preconditions`): health at or under AUTOFIGHT_STOP percent
 * ("too injured to fight recklessly"), confused (the Conf light), or caught
 * in a net or web (the Held light; `autofight_caught` in the rc lets Tab
 * struggle free instead). A guess past the rc, so the button is dimmed, not
 * taken away: the tap still goes to crawl, which has the last word.
 */
export function autofightRefused(p: { hp: number; hp_max: number; status: { light?: string }[] }): boolean {
  if (p.hp_max > 0 && 100 * p.hp <= AUTOFIGHT_STOP * p.hp_max) return true
  return p.status.some((s) => s.light === 'Conf' || s.light === 'Held')
}

export function deriveContext(state: GameState, scene: Scene, cam: Camera, layer: Layer): Context {
  const mode = deriveMode(state)
  const ahead = targetFor(scene, cellAhead(scene, cam.facing), false)
  const under = targetFor(scene, cellUnder(scene), true, floorItemsLabel(state))
  // what autofight would attack: a plant is hostile-attitude firewood and counts for nothing (scene `isThreat`)
  const inView = monstersInView(scene)
  const hostiles = inView.filter(isThreat).length
  const p = state.player
  const ctx: Context = { mode, layer, ahead, under, hostilesInView: hostiles, monstersInView: inView.length, readiedAction: readiedAction(p.quiver_desc) }
  const quivered = p.quiver_item >= 0 ? p.inv[p.quiver_item]?.tile : undefined
  if (ctx.readiedAction && quivered !== undefined) ctx.readiedTile = quivered
  if (p.hp < p.hp_max || p.mp < p.mp_max) ctx.injured = true
  if (reaches(p)) ctx.reaches = true
  if (autofightRefused(p)) ctx.fightRefused = true
  if (mode === 'yesno' || mode === 'prompt') ctx.prompt = parsePrompt(state)
  if (mode === 'more') ctx.moreText = state.messages.moreText || '--more--'
  if (mode === 'menu') {
    ctx.menu = menuContext(state)
    if (ctx.menu?.menu.type === 'crt') ctx.crtTag = ctx.menu.menu.tag
  }
  if (mode === 'crt') ctx.crtTag = 'crt'
  if (mode === 'text' && state.textInput?.tag) ctx.textTag = state.textInput.tag
  if (mode === 'levelmap') {
    // the map's own cursor (tileweb.cc load_dungeon: CURSOR_MAP), not the mouse's
    const c = state.cursors[2] ?? state.cursors[0]
    ctx.mapCursorHome = !c || (c.x === scene.player.x && c.y === scene.player.y)
    const cell = c ? getCell(scene, c.x, c.y) : undefined
    ctx.mapCursorExcluded = !!cell?.flags.excludeRoot
    if (c && cell?.flags.excludeRoot) {
      const wide = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => (dx || dy) && !!getCell(scene, c.x + dx, c.y + dy)?.flags.excluded))
      ctx.mapCursorExclusion = cell.kind === 'door' || cell.feature?.type === 'door' ? 'gate' : wide ? 'wide' : 'tile'
    }
    for (const cl of scene.cells.values()) if (cl.flags.excludeRoot) {
      ctx.levelExcluded = true
      break
    }
  }
  if (mode === 'targeting') {
    // directn.cc: a fire's aim prints "Q - select action" in its hint; a spell's does not, and cycles nothing
    for (let i = state.messages.lines.length - 1; i >= 0 && i >= state.messages.lines.length - 6; i--) {
      const t = formattedStringToText(state.messages.lines[i].text)
      if (t.startsWith('Press: ')) {
        ctx.aimQuiver = t.includes('select action')
        // the primary attack's line comes just before (directn.cc `describe_cell`); a fire's is the quiver's, a spell's names no item
        const top = i > 0 ? formattedStringToText(state.messages.lines[i - 1].text).trim() : ''
        const verb = !ctx.aimQuiver && /^([A-Z][a-z]*(?: [a-z]+)*): [a-zA-Z-]\) /.exec(top)?.[1]
        if (verb) ctx.aimVerb = verb
        break
      }
    }
    const c = state.cursors[0]
    if (c) {
      const onPlayer = c.x === scene.player.x && c.y === scene.player.y
      const t = targetFor(scene, getCell(scene, c.x, c.y), onPlayer, onPlayer ? floorItemsLabel(state) : null)
      ctx.cursor = onPlayer && t.kind === 'none' ? { kind: 'none', label: 'here' } : t
    }
  }
  if (mode === 'popup' || mode === 'newgame') ctx.popupType = topPopup(state)?.type
  if (mode === 'newgame') {
    const back = newgameBack(topPopup(state)?.data as Record<string, unknown> | undefined)
    if (back !== undefined) ctx.newgameBack = back
  }
  return ctx
}
