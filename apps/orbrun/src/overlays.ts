import {
  cm,
  formattedStringToHtml,
  formattedStringToText,
  topMenu,
  topPopup,
  MenuFlag,
  Keys,
  type ClientMessage,
  type GameState,
  type InvItem,
  type MenuState,
  type Popup,
} from '@orbrun/webtiles'
import type { Gamedata } from '@orbrun/gamedata'
import type { Dir8 } from '@orbrun/scene'
import { controlsSheet } from './controls-sheet'
import { h, clear, escapeHtml, onDprChange, snapToPixels } from './dom'
import { Osk, oskPrompts, type OskOp, type OskTarget } from './osk'
import commands from '../data/commands.json'
import { FocusNav, focusStep, tapLights, type Focusable, type FocusInfo, type FocusOp, type FocusOptions } from './focus'
import { crtPlainText, scrapeCrt, stackSkills } from './crt-scrape'
import { focusFallback, numberPrompt, promptButtons, submitOnStartOnly, typedInLog, type Action, type BindingLabel } from './bindings'
import { CHARACTER_COMMANDS, GAMEPAD_COMMAND_KEYS, HELP_COMMAND, REPEAT_COMMAND, type CommandEntry, type CommandMenu } from './command-menu'
import { VIEW_OPTIONS } from './servers'
import { settingGroups, type SettingGroup } from './settings-rows'
import { glyph, glyphName } from './glyphs'
import { packRows, packStrip, turnKeys, type PackStrip } from './pack-tabs'
import { fits, menuColumns } from './menu-columns'
import { consoleHtml } from './console-text'
import { attachSwipe } from './swipe'
import { TabLean } from './tab-lean'
import { ACTION_TABS, actionNeighbour, actionTabOf, type ActionTabId } from './action-tabs'
import type { Button, PadKind } from './gamepad'
import { DEFAULT_YESNO, isFocusMode, promptLead, type Context, type Mode, type ParsedPrompt, type Switch } from './context'
import type { InputDevice } from './game'
import {
  cycleHeadersTarget,
  itemSelectable,
  lineDownTarget,
  lineUpTarget,
  menuClientHover,
  menuHasSections,
  menuKeyIntent,
  moreSwitchKeycode,
  parseMoreSwitches,
  pickSpendsTurn,
  printedSwitch,
  nextHoverableItem,
  relativeHover,
  relativeHoverTarget,
  scrollKeyIntent,
  snapHoverTarget,
  SCROLLER_POPUPS,
  type MenuNavKey,
  type NavKeyLike,
  type ScrollKey,
  type Visible,
} from './menu-nav'

/**
 * The game menu (main.cc `GameMenu`, opened by Esc and by the action panel's
 * button): the one server menu Orbrun adds a row of its own to, since its
 * list is fixed on the server and Orbrun's settings belong on the screen that
 * already holds Save and Quit. The row reads like the server's own
 * (menu.cc `MenuEntry::_get_text_preface`: hotkey, " - ", label).
 */
const GAME_MENU_TAG = 'game_menu'
const GAME_MENU_ROW_KEY = 'o'
const GAME_MENU_ROW_TEXT = ` ${GAME_MENU_ROW_KEY} - Orbrun settings`

/** crawl's tile for each settings group's row, as the Start menu's rows carry theirs */
const SETTING_GROUP_TILES: Record<SettingGroup, string> = { View: 'CMD_DISPLAY_MAP', Controls: 'CMD_KEYBOARD', Interface: 'CMD_DISPLAY_CHARACTER_STATUS' }

export interface OverlayHooks {
  /** the connected controller's family, for the glyphs on the controls sheet */
  padKind?(): PadKind
  send(msg: ClientMessage): void
  gamedata(): Gamedata | null
  watching(): boolean
  /** client-side overlay closed (palette, system menu) */
  onClientOverlayChange(): void
  onSystemAction(op: string): void
  /** one group's settings page, with what its Back does and what opens the Gamepad controls sheet (settings-panel.ts) */
  settingsPanel(group: SettingGroup, back: () => void, controls: () => void): { el: HTMLElement; rows: HTMLElement[] }
  /** one of X's actions as tabs picked, by a click or the bumpers (action-tabs.ts, game.ts `openActionTab`) */
  actionTab?(to: ActionTabId): void
  /** a finger swiped sideways over a screen: the d-pad's Right (1) or Left (-1), swipe.ts */
  swipe?(step: 1 | -1): void
  /** a letter went into a field typed in the message log (`typedInLog`), which the pane shows */
  typed?(): void
}

export interface TileRef {
  t: number
  /** the server's texture index; absent for a tile named by its global id (a monster's `fg_idx`, a doll part) */
  tex?: number
  ymax?: number
  /** offsets within the cell, as an mcache entry gives them */
  ox?: number
  oy?: number
}

/** Joining a god from its description at an altar: its footer stop, lit as the screen opens. */
const GOD_JOIN = 'Join religion'

/** An action a popup offers, in the order the pad's face buttons take them. */
export interface PopupAction {
  /** the key the official client would send for it */
  key: string
  label: string
  send(): void
  /** where a switch of a popup's more line is drawn, for its colours (`switchColours`) */
  el?: HTMLElement
  /** a row of the popup's list (a book's spell), which a finger taps where it stands: no touch button of its own (`popupSwitches`) */
  row?: boolean
}

/**
 * Draw a list of tile refs into a canvas (menu icons, describe headers),
 * `size` CSS pixels square. The canvas holds exactly the device pixels it
 * covers, so the browser never scales it: left to scale, it took the
 * pixelated path while the canvas was a layer of its own and a filtered one
 * once the window lost focus, and the icon changed under the player.
 */
export function tileCanvas(gd: Gamedata | null, tiles: TileRef[], scale = 1, size = 32 * scale): HTMLCanvasElement {
  const c = h('canvas', { class: 'tile' })
  c.style.width = size + 'px'
  c.style.height = size + 'px'
  const draw = () => drawTiles(c, gd, tiles, size)
  draw()
  tileRedraws.set(c, draw)
  watchTileDpr()
  // onto whole device pixels once it stands in the page, and again when the popup it is in has finished arriving
  requestAnimationFrame(() => snapToPixels(c))
  return c
}

/** every tile canvas's own drawing, run again for the new density when the window changes screens (`onDprChange`) */
const tileRedraws = new WeakMap<HTMLCanvasElement, () => void>()
let tileDprWatched = false
function watchTileDpr() {
  if (tileDprWatched) return
  tileDprWatched = true
  onDprChange(() => {
    for (const c of document.querySelectorAll<HTMLCanvasElement>('canvas.tile')) {
      tileRedraws.get(c)?.()
      snapToPixels(c)
    }
  })
  document.addEventListener('animationend', (ev) => {
    if (ev.target instanceof Element) for (const c of ev.target.querySelectorAll<HTMLCanvasElement>('canvas.tile')) snapToPixels(c)
  })
}

function drawTiles(c: HTMLCanvasElement, gd: Gamedata | null, tiles: TileRef[], size: number) {
  const px = Math.round(size * (window.devicePixelRatio || 1))
  c.width = px
  c.height = px
  if (!gd) return
  const ctx = c.getContext('2d')
  if (!ctx) return
  // device pixels per tile pixel: keep it whole (a 32px icon on a 1x or 2x screen). At a fraction, Chrome's GPU and
  // CPU canvases sample the atlas differently, and it redraws a small canvas on whichever it likes, so the icon changes
  const k = px / 32
  ctx.imageSmoothingEnabled = !Number.isInteger(k)
  ctx.imageSmoothingQuality = 'high'
  for (const t of tiles) {
    const rect = gd.tile(t.t, t.tex === undefined ? undefined : String(t.tex))
    if (!rect) continue
    const img = gd.atlas(rect.atlas)
    if (!img) continue
    let hh = rect.h
    if (t.ymax !== undefined && t.ymax < rect.oy + rect.h) hh = Math.max(0, t.ymax - rect.oy)
    if (hh <= 0) continue
    const x = (rect.ox + (t.ox || 0)) * k
    const y = (rect.oy + (t.oy || 0)) * k
    ctx.drawImage(img as CanvasImageSource, rect.sx, rect.sy, rect.w, hh, x, y, rect.w * k, hh * k)
  }
}

/**
 * A command row's icon, by tile name (command-menu.ts `tile`). Crawl's own
 * command icons live in the GUI atlas (`CMD_*`, the ones its touch command bar
 * draws, tilereg-cmd.cc); the item tiles the other rows borrow live in main,
 * and a monster's (the touch bar's In view eye) in the player atlas.
 * The id carries its own atlas -- `Gamedata.tile` finds the module by id range
 * -- so the caller needs no texture index. Undefined until gamedata has
 * loaded, and for a name this version of crawl does not have.
 */
export function commandTileId(gd: Gamedata | null, name: string | undefined): number | undefined {
  if (!gd || !name) return undefined
  return gd.gui.id(name) ?? gd.main.id(name) ?? gd.player.id(name)
}

/**
 * A tab's name, in a span of its own so a strip too narrow for every name
 * (a phone held upright) can fold the others to their icons; the name stays
 * on the button for screen readers and as its tooltip.
 */
function tabName(label: string): HTMLElement {
  return h('span', { class: 'tab-name' }, label)
}

/**
 * Folds a tab strip to fit its row: while every name does not fit, the tabs
 * but the current one show only their icons. Measured again whenever the row
 * resizes; the returned refit is for when the current tab changes in place.
 */
function fitTabs(tabs: HTMLElement): () => void {
  const refit = () => {
    tabs.classList.remove('tight')
    if (tabs.scrollWidth > tabs.clientWidth) tabs.classList.add('tight')
  }
  new ResizeObserver(refit).observe(tabs)
  return refit
}

/** ui-layouts.js fmt_body_txt: a paragraph to each blank line; each paragraph's lines kept fit for a narrow popup (console-text.ts) */
function fmtBody(txt: string): string {
  return txt
    .split('\n\n')
    .filter((s) => s !== '')
    .map((s) => '<pre>' + consoleHtml(s) + '</pre>')
    .join('')
}

/**
 * A god describe popup's pane (ui-layouts.js describe_god). The overview is
 * the god's description, a Title/Favour table and the powers it grants, each
 * in the god's colour (a power the player cannot use yet comes through
 * darkgrey); the other panes are the powers text with its table, the wrath,
 * and whatever `extra` table the god adds.
 */
function godPane(d: Record<string, unknown>, pane: number): HTMLElement {
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
  const colour = typeof d.colour === 'number' ? (d.colour as number) : 7
  const body = h('div', { class: 'body' })
  const tbl = (txt: string) => h('div', { class: 'tbl', html: formattedStringToHtml(txt) })
  if (pane === 1) {
    body.append(h('div', { html: fmtBody(str('powers')) }))
    if (str('info_table')) body.append(tbl(str('info_table')))
    return body
  }
  if (pane === 2) return h('div', { class: 'body', html: fmtBody(str('wrath')) })
  if (pane === 3) {
    body.append(tbl(str('extra')))
    return body
  }
  body.append(h('div', { class: 'desc', html: fmtBody(str('description')) }))
  const table = h('table', { class: 'god-favour' })
  for (const [label, value] of [
    ['Title', str('title')],
    ['Favour', str('favour')],
  ])
    table.append(h('tr', null, h('td', null, label), h('td', null, '-'), h('td', { class: 'fg' + colour, html: formattedStringToHtml(value) })))
  body.append(table)
  const powers = h('div', { class: 'god-powers' })
  powers.append(h('div', { class: 'power' }, h('div', null, 'Granted powers'), h('div', null, '(Cost)')))
  // the server's list arrives as a block of lines; the official client drops its
  // heading and its trailing blank, then splits each line into the power and its cost
  for (const line of str('powers_list').split('\n').slice(3, -1)) {
    const m = /^(<[a-z]*>)?(.*\.) *(\(.*\))?$/.exec(line)
    if (!m) continue
    powers.append(h('div', { class: 'power fg' + (m[1] === '<darkgrey>' ? 8 : colour) }, h('div', null, m[2]), h('div', null, m[3] || '')))
  }
  body.append(powers)
  return body
}

/**
 * The tiles a monster describe popup draws in its header (ui-layouts.js
 * describe_monster). A monster is named by its foreground tile id, not by a
 * `tile` field: a plain sprite is that one tile, while a monster built from a
 * player doll or an mcache is the stack of its parts, each at the offset its
 * mcache entry gives it. A part taller than a cell hangs below the top, as
 * draw_dolls does.
 */
export function monsterTiles(gd: Gamedata | null, d: Record<string, unknown>): TileRef[] {
  const fg = typeof d.fg_idx === 'number' ? d.fg_idx : 0
  const doll = (Array.isArray(d.doll) ? d.doll : []).filter((x): x is [number, number] => Array.isArray(x) && typeof x[0] === 'number')
  const mcache = (Array.isArray(d.mcache) ? d.mcache : []).filter((x): x is [number, number, number] => Array.isArray(x) && typeof x[0] === 'number')
  const r = gd?.ranges
  const drop = (id: number) => Math.max(0, (gd?.tile(id)?.h ?? 32) - 32)
  if (r && fg >= r.mainMax && doll.length) {
    const off = new Map<number, [number, number, number]>()
    for (const m of mcache) off.set(m[0], m)
    const base = drop(doll[0][0])
    return doll.map((part) => {
      const m = off.get(part[0])
      return { t: part[0], ymax: part[1], ox: m?.[1] || 0, oy: base + (m?.[2] || 0) }
    })
  }
  if (r && fg >= r.mcacheStart && mcache.length) return mcache.map((m) => ({ t: m[0], ox: m[1], oy: m[2] + drop(m[0]) }))
  return fg > 0 ? [{ t: fg }] : []
}

/**
 * A spell's description, as the official format_spell_html does: the `Level:`
 * line is one field per column, so its spaces are held together rather than
 * left to wrap.
 */
function spellDescHtml(txt: string): string {
  const m = txt.match(/(^[\s\S]*\n\n)(Level: [^\n]+)(\n\n[\s\S]*)$/)
  if (!m) return fmtBody(txt)
  // the spaces carry a marker across the colour pass, so they become non-breaking in the
  // line's own text and not inside the spans the colour tags turn into
  const level = formattedStringToHtml(m[2].replace(/ /g, '\u0000')).replace(/\u0000/g, '&nbsp;')
  return fmtBody(m[1]) + level + fmtBody(m[3])
}

/**
 * One entry of a describe popup's `actions` string ("(w)ield", "or (d)rop.").
 * Mirrors clickify_action in the official ui-layouts.js: a trailing period and
 * an "or " prefix are decoration, the key is the parenthesised character.
 */
interface ActionWord {
  prefix: string
  suffix: string
  text: string
  key: string | null
}

function parseActionWord(w: string): ActionWord {
  let suffix = ''
  let prefix = ''
  if (w.endsWith('.')) {
    suffix = '.'
    w = w.slice(0, -1)
  }
  if (w.startsWith('or ')) {
    prefix = 'or '
    w = w.substr(3)
  }
  const m = w.match(/\(.\)/)
  return { prefix, suffix, text: w, key: m ? m[0][1] : null }
}

/**
 * What a formatted scroller does with keys it never prints, as a describe
 * popup's actions line would spell them. The dungeon overview (Ctrl-O,
 * dgn-overview.cc `_process_command`: `G` travels, `_` travels to an altar,
 * `$` searches the shops, `!` annotates; it has no tag, its text opens with
 * its own title behind colour tags and indent: `<lightgrey>    <white>Dungeon
 * Overview...`, as CDI sent it on 2026-09-10). The help screen (command.cc `help_popup`, tag `help`:
 * every "<w>k</w>: Section" line of its menu is a key it takes; the manual
 * replaces the text when one is pressed, so the tag names it, not the text).
 */
function scrollerActions(tag: string, text: string, pushed = text): string {
  if (/^(\s|<[^>]+>)*Dungeon Overview and Level Annotations/.test(text)) return '(G) Travel, (_) Altar, ($) Shops, (!) Annotate'
  if (tag === 'help' || /Dungeon Crawl Help/.test(text)) {
    // the menu is the text the popup was pushed with; a section shown since replaced it
    const out: string[] = []
    const re = /<w>(.)<\/w>: ([^\n<]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(pushed))) out.push('(' + m[1] + ') ' + m[2].trim())
    return out.join(', ')
  }
  return ''
}

/**
 * The travel depth prompt's own keys (travel.cc `_travel_depth_munge`), on
 * the pad's keyboard as a labelled row: each is sent at once, and the server
 * asks again with the moved default, which Enter then takes.
 */
const TRAVEL_DEPTH_KEYS: { ch: string; label: string }[] = [
  { ch: '<', label: 'Up' },
  { ch: '>', label: 'Down' },
  { ch: '^', label: 'Entrance' },
  { ch: '$', label: 'Deepest' },
]

/**
 * The `actions` string is joined with ", " on the server (describe.cc
 * _actions_desc). A word keeps the text the line prints, parentheses and all
 * ("(d)rop", not "Drop"): the word is a row of the popup, and the pad's chip
 * names the row it fires with the row's own characters, so what the hint says
 * and what the screen says are the same string. The "or " prefix and the
 * trailing period are the sentence's, not the word's (`parseActionWord`), and
 * `clickifyActions` leaves them outside the clickable span too.
 */
function parseActions(text: string): { key: string; label: string }[] {
  if (!text) return []
  const out: { key: string; label: string }[] = []
  for (const w of text.split(', ')) {
    const a = parseActionWord(w)
    if (!a.key) continue
    const label = a.text.trim()
    out.push({ key: a.key, label: label || a.key })
  }
  return out
}

/**
 * A switch drawn as text (`[!] words`, between two offsets of `root`'s
 * text): its bracketed key and its words, each as html in the colours it is
 * drawn in, so the touch button reads as the footer does (the key in its
 * colour, the lit half of `auto|manual` bright). A `|` may end a caption's
 * line.
 */
export function switchColours(root: HTMLElement, start: number, end: number, key: string): { keyHtml: string; wordHtml: string } {
  const text = root.textContent ?? ''
  const keyEnd = Math.min(end, start + key.length + 2)
  let word = keyEnd
  while (word < end && text[word] === ' ') word++
  return { keyHtml: colouredSlice(root, start, keyEnd), wordHtml: colouredSlice(root, word, end).replace(/\.((?:<\/span>)?)$/, '$1').replace(/\|/g, '|<wbr>') }
}

/** what `switchLook` has read off a switch drawn as text, by its element and range */
const switchLooks = new WeakMap<HTMLElement, Map<string, { keyHtml: string; wordHtml: string }>>()

/** A switch drawn as text, in its colours (`switchColours`), read once an element: the touch bar asks every frame. */
function switchLook(root: HTMLElement, start: number, end: number, key: string): { keyHtml: string; wordHtml: string } {
  let byRange = switchLooks.get(root)
  if (!byRange) switchLooks.set(root, (byRange = new Map()))
  const id = start + ':' + end + ':' + key
  let look = byRange.get(id)
  if (!look) byRange.set(id, (look = switchColours(root, start, end, key)))
  return look
}

/** `root`'s text between two offsets as html, a span a run of one colour (the `fgN` class of the element it stands in) */
function colouredSlice(root: HTMLElement, start: number, end: number): string {
  let out = ''
  let run = ''
  let cur: string | null = null
  const flush = () => {
    if (run) out += cur ? `<span class="${cur}">${escapeHtml(run)}</span>` : escapeHtml(run)
    run = ''
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let pos = 0
  for (let n = walker.nextNode(); n && pos < end; n = walker.nextNode()) {
    const t = n.nodeValue ?? ''
    const a = Math.max(start, pos)
    const b = Math.min(end, pos + t.length)
    if (a < b) {
      let fg: string | null = null
      for (let el = n.parentElement; el; el = el === root ? null : el.parentElement) {
        const m = typeof el.className === 'string' ? /\bfg\d+\b/.exec(el.className) : null
        if (m) {
          fg = m[0]
          break
        }
      }
      if (fg !== cur) {
        flush()
        cur = fg
      }
      run += t.slice(a - pos, b - pos)
    }
    pos += t.length
  }
  flush()
  return out
}

function clickifyActions(text: string): string {
  return text
    .split(', ')
    .map((w) => {
      const a = parseActionWord(w)
      const attr = a.key ? ` data-hotkey="${escapeHtml(a.key)}"` : ''
      return a.prefix + `<span${attr}>${escapeHtml(a.text)}</span>` + a.suffix
    })
    .join(', ')
}

/**
 * The new-game buttons' icons: 32px, or on an upright phone about 24, at a
 * whole number of device pixels per tile pixel where the screen allows, so
 * they stay crisp (drawTiles). With the letters gone (markHotkeyPrefix) that
 * fits the background screen's three columns.
 */
function newgameIconSize(): number {
  if (!window.matchMedia(PHONE_UPRIGHT).matches) return 32
  const dpr = window.devicePixelRatio || 1
  return (32 * Math.max(1, Math.round((dpr * 24) / 32))) / dpr
}

/**
 * Put a new-game button's key ("a - ", "Space - ") in a span of its own, so
 * an upright phone, which types no letters, can drop it and fit the grid's
 * three columns (styles.css .newgame .key-prefix).
 */
function markHotkeyPrefix(btn: HTMLElement) {
  const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT)
  let node: Text | null
  while ((node = walker.nextNode() as Text | null) && !node.data.trim()) {}
  const m = node?.data.match(/^\s*\S+ - /)
  if (!node || !m) return
  node.splitText(m[0].length)
  node.replaceWith(h('span', { class: 'key-prefix' }, node.data))
}

/**
 * A Range over `[start, end)` of an element's text, wherever the tags fall.
 * The range may cross element boundaries (a more-line switch runs from a
 * plain `[` into the coloured span holding its key); `extractContents` then
 * clones the ancestors it only half covers, so the colours survive the move.
 */
function textRange(root: HTMLElement, start: number, end: number): Range | null {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let at = 0
  let from: { node: Node; offset: number } | null = null
  let to: { node: Node; offset: number } | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const len = node.textContent?.length ?? 0
    if (!from && at + len >= start) from = { node, offset: start - at }
    if (!to && at + len >= end) to = { node, offset: end - at }
    at += len
  }
  if (!from || !to) return null
  const range = root.ownerDocument.createRange()
  range.setStart(from.node, from.offset)
  range.setEnd(to.node, to.offset)
  return range
}

/**
 * Wrap each column of `el`'s text (menu-columns.ts) in a span of its own, the
 * text and its colours as they were, so styles.css can lay the row out anew
 * where crawl's padded line would wrap.
 */
function splitColumns(el: HTMLElement, starts: number[]) {
  const len = el.textContent?.length ?? 0
  const bounds = [0, ...starts.map((s) => Math.min(s, len)), len]
  const cells = bounds.slice(0, -1).map((start, i) => {
    const cell = h('span', { class: 'col' })
    const range = start < bounds[i + 1] ? textRange(el, start, bounds[i + 1]) : null
    if (!range) return cell
    // a cell inside one colour's span comes out bare; the spans it sits in go back round it
    let content: Node = range.cloneContents()
    for (let up = range.commonAncestorContainer; up !== el; up = up.parentNode!) {
      if (up.nodeType !== Node.ELEMENT_NODE) continue
      const wrap = up.cloneNode(false)
      wrap.appendChild(content)
      content = wrap
    }
    cell.append(content)
    return cell
  })
  el.replaceChildren(...cells)
  el.classList.add('cols')
}

/** Official textinput.js keeps the last ten entries per historyId (up/down recall). */
const HISTORY_SIZE = 10
const histories: Record<string, string[]> = {}

// ------------------------------------------------------------------ overlays

type ClientOverlayKind = 'choices' | 'palette' | 'system' | 'bindings' | 'settings' | 'actions'

/**
 * One entry of the command catalogue (data/commands.json), generated from the
 * server's default key table (cmd-keys.h). `mode` is the key-table section the
 * command lives in; `key` is the literal the official client would send, `ck`
 * the name of a CK_* constant for keys that have no character.
 */
interface CatalogueCommand {
  id: string
  label: string
  category: string
  mode: 'command' | 'levelmap' | 'targeting' | 'menu'
  key?: string
  ck?: string
}
const CATALOGUE = commands as CatalogueCommand[]

/** Categories of one key-table section, catalogue order, 'all' first. */
function categoriesFor(mode: string): string[] {
  return ['all', ...Array.from(new Set(CATALOGUE.filter((c) => c.mode === mode).map((c) => c.category)))]
}

/** The message the official client sends for a catalogue command's key. */
function commandMessage(c: CatalogueCommand): ClientMessage | null {
  if (c.ck) {
    const code = (Keys as unknown as Record<string, number>)[c.ck]
    return code === undefined ? null : cm.key(code)
  }
  if (!c.key) return null
  const code = c.key.charCodeAt(0)
  // control characters, Esc, Enter, Tab go as keycodes; everything else is typed text
  return c.key.length === 1 && code < 32 ? cm.key(code) : cm.input(c.key)
}

export type ClientOverlayOp =
  | 'next'
  | 'prev'
  | 'select'
  | 'cancel'
  /** put the whole overlay away, wherever in it the cursor is (Select, the button that opened it) */
  | 'close'
  | 'pageNext'
  | 'pagePrev'
  | 'bumperNext'
  | 'bumperPrev'
  | 'left'
  | 'right'
  | 'catNext'
  | 'catPrev'
  | 'keyboard'
  | 'space'
  | 'submit'
  | 'backspace'
  | 'first'
  | 'last'

/** A more-line switch made walkable (Overlays.hotSwitches): its key, its words, and where it is drawn. */
interface MoreSwitchEl {
  key: string
  label: string
  el: HTMLElement
  /** the line of the more text it is on, and the character it starts at there */
  line: number
  col: number
}

/** LB / RB on a new-game grid move the cursor this many rows. */
const NEWGAME_PAGE_ROWS = 5
/** the width styles.css drops the new-game letters at */
const PHONE_UPRIGHT = '(max-width: 600px)'

export class Overlays {
  root: HTMLElement
  private hooks: OverlayHooks
  private lastUiRev = -1
  /** the skills screen as last laid out, for a resize to lay it out again when its room changes (`crtLayout`) */
  private crtFitted: { tag: string; lines: string[]; key: string; el: HTMLElement } | null = null
  private menuEl: HTMLElement | null = null
  /** the menu `menuEl` shows (the top one), for the scroll memo */
  private menuTop: MenuState | null = null
  /** shows or hides the top menu's `more` line from its overflow; run before any scroll is set, since it changes the body's height */
  private menuMore: (() => void) | null = null
  private hovered = -1
  /** a row of the pack as drawn, measured once it is: what sizes the pack's height */
  private packRowPx = 0
  /**
   * The switches of the top menu's more line, once they are the cursor's
   * (the shop's `[!] buy|examine`, `[/] sort`, `[Enter] buy marked items`,
   * `[Esc] exit`), and where the cursor sits among them: -1 while it is on
   * the rows. Down past the last row walks into them, up walks back.
   */
  private menuFooter: MoreSwitchEl[] = []
  /** the top CRT screen's footer switches (the skills screen's `[=] set a skill target`), as scraped (crt-scrape.ts) */
  private crtFooter: { sw: Switch; root: HTMLElement; start: number; end: number }[] = []
  private menuFooterIndex = -1
  /** the menu the footer cursor belongs to, so a rebuild of the same menu keeps it and a menu opened after (even one with the same tag) starts on its rows */
  private menuFooterOf: MenuState | null = null
  /**
   * Orbrun's own row on the game menu, and the server item it is drawn above
   * (the separator before Quit). It sits inside the menu's list but is kept
   * out of `menuBody`, so every index the server sends still lines up with
   * the element that draws it.
   */
  private menuExtra: { at: number; el: HTMLElement } | null = null
  /** the cursor is on that row: the server's hover stays where it is, unlit */
  private menuExtraOn = false
  /** the game menu the row was last built for, so a fresh opening seats the cursor once */
  private gameMenuFor: MenuState | null = null
  /** the row the game menu was last left on, so it opens where the player left it */
  private gameMenuLast: number | 'extra' = -1
  private scrollTimer: number | null = null
  /** the top popup's element and state, for its scroller */
  private popupEl: HTMLElement | null = null
  private popupTop: Popup | null = null
  /**
   * Scroll position of each server overlay's body, by the state object it
   * draws, so a rebuild (an `update_menu_items` chunk, a `ui-state`, a
   * `menu_scroll`) keeps the reader's place; the official client keeps its
   * DOM and never has to. Across too: the new-game grid scrolls sideways on
   * an upright phone, and the echo of a tap on its far column rebuilds it.
   */
  private scrollMemo = new WeakMap<object, { top: number; left: number }>()
  /** the last server scroll line applied per popup (`Popup.scrollSeq`) */
  private popupScrollApplied = new WeakMap<Popup, number>()
  private scrollerTimer: number | null = null
  /** a scroll the server asked for is being applied: do not report it back (ui-layouts.js scroller_from_server) */
  private scrollerFromServer = false
  private clientOverlay: {
    kind: ClientOverlayKind
    el: HTMLElement
    focus: number
    items: HTMLElement[]
    filter?: HTMLInputElement
    category?: number
    categories?: string[]
    rebuild?: () => void
    /** what closing this one goes back to: the menu it was opened from, on the row that opened it */
    back?: () => void
  } | null = null
  /** the pause menu's last row, by its label, and how it was drawn: it opens again where it was left, and Back off the screens it leads to comes back to it */
  private systemAt: string | null = null
  private osk = new Osk(oskPrompts(), () => this.hooks.padKind?.() ?? 'generic')
  /** the server-driven text field the pad types into (init_input, menu filter, seed) */
  private textTarget: OskTarget | null = null
  /** who spoke last (`setDevice`): a server text prompt brings the on-screen keyboard up only for the pad */
  private device: InputDevice = 'keyboard'
  private currentTextTarget(): OskTarget | null { return this.textTarget }
  /** the seed-selection popup's field, wired when the matching init_input is up */
  private seedInput: HTMLInputElement | null = null
  /** a line read in the message pane: under a finger, its popup stands unseen over the pane (`placeLogInput`) */
  private logInput: HTMLElement | null = null
  private actions: PopupAction[] = []
  private gen = 0
  /** the focus layer's cursor over the top server overlay, or over the prompt strip */
  private nav = new FocusNav()
  /** focusables the top server overlay registered on its last build, with its identity and how the cursor behaves there */
  private focusables: Focusable[] = []
  private focusScreen = ''
  private focusOpts: FocusOptions = {}
  private focusInitial = 0
  /** the server moved the new-game focus itself: the cursor goes to `focusInitial` even on the same screen */
  private focusForce = false
  /** the prompt card (yes/no and multi-choice prompts; --more-- has none) and its focusables */
  private promptEl: HTMLElement | null = null
  private promptKey = ''
  /** the prompt the card is for, whatever the device: its cursor's screen */
  private promptScreen = ''
  private promptFocusables: Focusable[] = []
  /** where the cursor starts on a fresh card: the letter being moved on a letter picker, else the first chip */
  private promptInitial = 0
  /** one row of chips walked linearly, or the letter picker's grid */
  private promptFocusOpts: FocusOptions = { wrap: true, linear: true }
  /** newgame: the server's `button_focus` at the last build, so a move of its own re-seats our cursor and an echo of ours does not */
  private newgameFocus = ''
  /** bumped whenever either focus set is rebuilt, so syncFocus re-seats the cursor once */
  private focusGen = 0
  private focusSynced = -1
  /**
   * The mouse's position still counts: a hover takes the cursor only while it
   * does. A key or a pad button puts the pointer to sleep and only a real
   * move of the mouse wakes it — because moving the cursor scrolls the list,
   * and the row that slides under a resting pointer fires a `mouseenter` of
   * its own, which would drag the cursor back to the mouse and pin it there.
   * (menu.js has nothing like this: it hovers on `mouseover` and never moves
   * a hover of its own, so its lists have no cursor to lose.)
   */
  private pointerLive = true
  private pointerAt = { x: -1, y: -1 }

  /** the tab strip leaning under a swipe that has not lifted yet (tab-lean.ts); game.ts leans it for a swipe beside the menu too */
  readonly tabLean: TabLean

  constructor(host: HTMLElement, hooks: OverlayHooks) {
    this.hooks = hooks
    this.root = h('div', { class: 'overlay-stack' })
    host.append(this.root)
    this.root.addEventListener('pointermove', (ev) => this.pointerWakes(ev), { passive: true })
    // a click is the mouse speaking: the hover under it counts again, so a click straight after a key lands where the mouse is
    this.root.addEventListener('pointerdown', (ev) => this.pointerWakes(ev, true), { passive: true })
    this.tabLean = new TabLean(this.root)
    attachSwipe(this.root, (step) => this.hooks.swipe?.(step), (lean) => this.tabLean.lean(lean), (step) => this.tabLean.end(step))
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.refitCrt()).observe(this.root)
  }

  /** A mouse event over an overlay. Only a move that really moved wakes the pointer: a list scrolled under a still mouse can report one that did not. */
  private pointerWakes(ev: PointerEvent, always = false) {
    if (ev.pointerType !== 'mouse') return
    if (!always && ev.clientX === this.pointerAt.x && ev.clientY === this.pointerAt.y) return
    this.pointerAt = { x: ev.clientX, y: ev.clientY }
    this.pointerLive = true
  }

  get hasClientOverlay(): boolean {
    return !!this.clientOverlay
  }

  /** Which of the four menus is open (an empty tab of X's actions, or the Orbrun menu), so its key can close it again. */
  get openMenu(): CommandMenu | 'system' | null {
    const o = this.clientOverlay
    if (o?.kind === 'system') return 'system'
    // an empty tab of X's actions (showActionTabs)
    if (o?.kind === 'actions') return 'battle'
    return null
  }

  /**
   * The text field the pad can type into, when one is up: a server text
   * prompt, a menu filter (Ctrl-F title_prompt) or the seed field. Context
   * should treat the game as in 'text' mode while this is non-null.
   */
  activeInput(): HTMLInputElement | HTMLTextAreaElement | null {
    return this.textTarget?.input ?? null
  }

  /** The on-screen keyboard is showing (for either a server field or a client overlay). */
  get oskVisible(): boolean {
    return this.osk.visible
  }

  /**
   * The top popup scrolls its own text (a describe screen, the help, the
   * game-over report): space and the paging keys belong to the scroller
   * there, not to the cursor.
   */
  get popupScrolls(): boolean {
    return !!this.popupTop && SCROLLER_POPUPS.has(this.popupTop.type)
  }

  /**
   * The top overlay has more than it shows, so the bumpers have a page to
   * turn: a menu's list or a popup's text taller than its box, or a cursor's
   * list (the skills screen, the new-game grid) longer than a page of it.
   */
  pageable(ctx: Context): boolean {
    const over = (el: HTMLElement | null | undefined) => !!el && el.scrollHeight > el.clientHeight + 1
    if (ctx.mode === 'menu' && ctx.menu?.menu.type !== 'crt') return over(this.menuBody()?.body)
    if (ctx.mode === 'popup' || ctx.mode === 'ended') {
      if (over(this.popupScrollBody())) return true
    }
    const rows = this.nav.options.pageRows
    return !!rows && this.nav.count > rows
  }

  /** Actions the top popup offers, in pad order (A, X, Y, LT, RT). */
  popupActions(): { key: string; label: string }[] {
    return this.actions.map((a) => ({ key: a.key, label: a.label }))
  }

  /** Fire the i-th popup action. Returns false when there is none. */
  triggerPopupAction(i: number): boolean {
    const a = this.actions[i]
    if (!a) return false
    a.send()
    return true
  }

  update(state: GameState) {
    if (state.rev.ui === this.lastUiRev) return
    this.lastUiRev = state.rev.ui
    this.gen++
    const oskWasUp = this.osk.visible && !!this.textTarget
    // remember where the reader was in the overlays about to be rebuilt
    this.memoScroll()
    // remove server-driven overlays and rebuild
    for (const el of Array.from(this.root.children)) {
      const he = el as HTMLElement
      if (he === this.promptEl) continue
      if (!he.dataset.client || he.classList.contains('osk')) he.remove()
    }
    this.crtFitted = null
    this.menuEl = null
    this.menuTop = null
    this.crtFooter = []
    this.menuMore = null
    this.menuFooter = []
    this.menuExtra = null
    this.popupEl = null
    this.popupTop = null
    this.textTarget = null
    this.seedInput = null
    this.logInput = null
    this.actions = []
    this.focusables = []
    this.focusScreen = ''
    this.focusOpts = {}
    this.focusInitial = 0
    this.focusForce = false
    this.focusGen++
    // menus first (they are below popups pushed later, but both exist at once rarely)
    const menus = state.menus
    const popups = state.ui
    // Display order: the server's ui stack interleaves; we show menus then popups, the last on top.
    // The focus set is the top overlay's in mode priority (dialog > popup > menu > crt): each
    // renderer registers over the one before, so the last to register wins.
    // a `ui_cutoff` hid what was up when it arrived (state.ts applyCutoff), as game.js handle_set_ui_cutoff does
    // each of the server's overlays hangs 20px under the one before, up to three deep, and stands in the
    // middle only when crawl says `ui-centred` (styles.css .popup)
    let depth = 0
    const place = (el: HTMLElement, centred: boolean | undefined) => {
      if (centred) el.classList.add('centred')
      else el.style.setProperty('--depth', String(Math.min(depth, 3)))
      depth++
    }
    menus.forEach((m, i) => {
      // crawl's own Yes/No menu (tag `prompt`): the player's yes/no card asks it (updatePrompt); a spectator,
      // who has no card, sees the menu as it is
      if (m.tag === 'prompt' && !this.hooks.watching()) return
      const el = this.renderMenu(state, m, i === menus.length - 1)
      if (m.hidden) el.classList.add('hidden')
      place(el, m['ui-centred'])
      this.root.append(el)
    })
    if (!this.menuExtra) {
      this.gameMenuFor = null
      this.menuExtraOn = false
    }
    popups.forEach((p, i) => {
      const el = this.renderPopup(state, p, i === popups.length - 1)
      if (p.hidden) el.classList.add('hidden')
      place(el, p['ui-centred'])
      this.root.append(el)
    })
    if (state.uiState === 1 && menus.length === 0 && popups.length === 0) this.root.append(this.renderCrt(state))
    if (state.dialog) {
      const el = h('div', { class: 'popup dialog-html', html: state.dialog })
      this.root.append(el)
      // show_dialog html: whatever buttons or links it carries are the choices.
      // client.js handle_dialog wires every `[data-key]` element to send that
      // key, and nothing else: the save-transfer question the launcher asks at
      // game start (dgamelaunch-config crawl-git-launcher.sh) is two such
      // buttons, so without the wiring neither a click nor the cursor answers it.
      // The key goes as `input` bytes (client.js send_bytes), never as a `key`
      // message: the server writes `input` to the process's stdin, where the
      // launcher's `read` waits, and hands everything else to crawl's own
      // socket (process_handler.py handle_input), which is not open yet while
      // the launcher is still asking. A `key` would vanish and the question stay.
      const items: Focusable[] = []
      el.querySelectorAll('[data-key], button, input[type=button], input[type=submit], a').forEach((b, i) => {
        const be = b as HTMLElement
        const label = ((be as HTMLInputElement).value || be.textContent || 'OK').trim()
        const key = be.dataset.key
        const activate = key ? () => this.hooks.send(cm.inputBytes([key.charCodeAt(0)])) : () => be.click()
        // a click leaves the button focused in the DOM: the cursor follows it there,
        // so Enter right after acts on what was clicked, not on where the cursor was
        const at = i
        be.addEventListener('click', () => {
          this.nav.focus(at)
          if (key) activate()
        })
        // B and Escape answer the way the dialog's own refusal does. The html
        // lays the choices out itself (the transfer question floats them side by
        // side), so the set is linear: every arrow walks it whatever the layout.
        items.push({ label, el: be, activate, row: 0, col: i, cancel: /^(no|cancel)$/i.test(label) })
      })
      this.registerFocus('dialog', items, { wrap: true, linear: true })
    }
    const ti = state.textInput
    if (ti && !this.hooks.watching()) {
      if (ti.type === 'seed-selection' && this.seedInput) this.wireInput(this.seedInput, ti, true)
      else this.root.append(this.renderTextInput(state))
    }
    // a prompt of the server's comes with the on-screen keyboard up when the pad spoke last, so it has
    // its keys at once; the keyboard follows the field across rebuilds. After a physical keyboard or the
    // mouse the field stands alone and takes the typing (the on-screen keyboard would cover it and its
    // prompt, and show none of what was typed); X still brings it up (`oskOp`). The new game's seed
    // field waits to be asked. A finger gets the number pad of a number prompt at once (`oskFor`).
    const tt = this.currentTextTarget() // reassigned by the render helpers above
    const prompt = !!ti && ti.type !== 'seed-selection' && !this.hooks.watching() && !!tt && this.oskFor(tt, this.device)
    if (tt && (oskWasUp || prompt)) this.osk.attach(tt, this.oskHost(tt))
    else if (!tt && !this.clientOverlay) this.osk.detach()
    // now that the new elements are laid out: the reader's place, or the scroll the server asked for
    this.restoreScroll()
  }

  /** Record the top menu's and top popup's body scroll before their elements go. */
  private memoScroll() {
    if (this.menuTop) {
      const body = this.menuEl?.querySelector('.body') as HTMLElement | null
      if (body) this.scrollMemo.set(this.menuTop, { top: body.scrollTop, left: body.scrollLeft })
    }
    if (this.popupTop) {
      const body = this.popupScrollBody()
      if (body) this.scrollMemo.set(this.popupTop, { top: body.scrollTop, left: body.scrollLeft })
    }
  }

  /**
   * After a rebuild: put each body back where it was, then let the server's
   * word win. A menu keeps its hover in view (menu.js handle_size_change); a
   * popup takes the server's scroll line when a new one arrived and it was
   * not an echo of our own (ui-layouts.js recv_ui_scroll,
   * formatted_scroller_update: `!from_webtiles || is_watching()`).
   */
  private restoreScroll() {
    if (this.menuTop && this.menuEl) {
      // the `more` line takes its share of the height first, or the scroll would be clamped to a taller body
      this.menuMore?.()
      const body = this.menuEl.querySelector('.body') as HTMLElement | null
      const memo = this.scrollMemo.get(this.menuTop)
      if (body && memo) {
        body.scrollTop = memo.top
        body.scrollLeft = memo.left
      }
      this.scrollHoverIntoView()
    }
    const p = this.popupTop
    const body = this.popupScrollBody()
    if (p && body) {
      const memo = this.scrollMemo.get(p)
      if (memo) {
        body.scrollTop = memo.top
        body.scrollLeft = memo.left
      }
      if (p.scrollSeq !== undefined && this.popupScrollApplied.get(p) !== p.scrollSeq) {
        this.popupScrollApplied.set(p, p.scrollSeq)
        if (typeof p.scroll === 'number' && (!p.scrollFromWebtiles || this.hooks.watching())) {
          this.scrollerFromServer = true
          this.scrollToLine(body, p.scroll)
          this.scrollerFromServer = false
        }
      }
    }
  }

  // ------------------------------------------------------------------ menus

  private renderMenu(state: GameState, menu: MenuState, top: boolean): HTMLElement {
    const gd = this.hooks.gamedata()
    const el = h('div', { class: 'popup menu menu_' + menu.tag })
    if (menu.type === 'crt') {
      el.append(this.crtBody(state, menu.tag, top))
      return el
    }
    const title = h('div', { class: 'title', html: formattedStringToHtml(menu.title?.text || '') })
    const tp = menu.titlePrompt as { prompt: string; raw: boolean } | null | undefined
    if (tp && !tp.raw) {
      // official menu.js title_prompt: the title becomes the prompt plus a field;
      // Enter sends the text with a CR, Esc (focusout there) sends ESC
      title.innerHTML = escapeHtml(tp.prompt)
      const input = h('input', { class: 'text', type: 'text' })
      title.append(input)
      const target: OskTarget = {
        input,
        submit: () => this.hooks.send(cm.textInput(input.value + '\r')),
        cancel: () => this.hooks.send(cm.key(27)),
        special: (ch) => {
          // macro_mapping: '?' is help, sent as a key even inside the prompt (menu.js:714)
          if (menu.tag === 'macro_mapping' && ch === '?') {
            this.hooks.send(cm.key(63))
            return true
          }
          return false
        },
      }
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation()
        if (ev.key === 'Enter') {
          ev.preventDefault()
          target.submit()
        } else if (ev.key === 'Escape') {
          ev.preventDefault()
          target.cancel()
        } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && target.special!(ev.key)) ev.preventDefault()
      })
      if (!this.hooks.watching()) setTimeout(() => input.focus(), 30)
      this.textTarget = target
    }
    // a console table (the spells, the abilities): its columns in spans of their own, laid out anew on an upright phone (styles.css .cols)
    const cols = tp ? null : menuColumns(formattedStringToText(menu.title?.text || ''), menu.items.map((it) => (it && (it.level ?? 2) === 2 ? formattedStringToText(it.text || '') : '')))
    if (cols) {
      el.style.setProperty('--menu-cols', cols.widths.map((w) => w + 'ch').join(' '))
      const head = h('span')
      head.append(...title.childNodes)
      title.append(head)
      splitColumns(head, cols.starts)
    }
    const strip = top ? packStrip(menu, state) : null
    // one of X's actions: the tabs over crawl's title, which keeps its column heads (failure, cost)
    const action = top ? actionTabOf(menu) : null
    if (action) {
      el.classList.add('action-tabs')
      el.append(this.actionStrip(action))
    }
    // the pack's tabs stand in for its title, which only names the page and the keys that turn it
    // (unless the title has become the filter's field)
    if (!strip || (tp && !tp.raw)) el.append(title)
    if (strip) el.append(this.packTabs(strip))
    const body = h('div', { class: 'body' })
    const ol = h('ol')
    if (strip) {
      // one size whatever the page: as wide as styles.css says, as tall as the fullest page's rows. The rows hold
      // that height, not the body, so where the popup's height runs out the body still gives way and scrolls
      el.classList.add('paged-pack')
      ol.style.minHeight = `min(${packRows(state)} * var(--pack-row, ${this.packRowPx ? this.packRowPx + 'px' : '2.2em'}), 64vh)`
      requestAnimationFrame(() => {
        const row = body.querySelector('li.level2')?.getBoundingClientRect().height
        if (!row || row === this.packRowPx) return
        this.packRowPx = row
        body.style.setProperty('--pack-row', row + 'px')
      })
    }
    const arrows = !!(menu.flags & MenuFlag.ARROWS_SELECT)
    for (let i = 0; i < menu.items.length; i++) {
      const it = menu.items[i]
      const li = h('li', { class: 'level' + (it?.level ?? 2) + ' fg' + (it?.colour ?? 7) })
      if (!it) {
        li.textContent = '...'
        ol.append(li)
        continue
      }
      if (it.tiles && it.tiles.length) li.append(tileCanvas(gd, it.tiles))
      const text = h('span', { html: formattedStringToHtml(it.text || '') })
      if (cols && (it.level ?? 2) === 2 && fits(text.textContent || '', cols.starts)) splitColumns(text, cols.starts)
      li.append(text)
      const selectable = (it.level ?? 2) === 2 && (menu.tag === 'use_item' || (it.hotkeys && it.hotkeys.length) || arrows)
      if (selectable) {
        li.classList.add('selectable')
        // where taking a row spends a turn, a finger lights it first, as the arrows would, and a
        // tap on the lit row takes it; elsewhere a tap takes it at once
        tapLights(li, () => !pickSpendsTurn(menu) || this.hovered === i, () => this.setHover(menu, i, true))
        li.addEventListener('click', () => {
          if (arrows) {
            this.setHover(menu, i, true)
            this.hooks.send(cm.key(menu.flags & MenuFlag.MULTISELECT ? 32 : 13))
          } else if (it.hotkeys && it.hotkeys.length) this.hooks.send(cm.key(it.hotkeys[0]))
        })
      }
      if (it.preselected) li.classList.add('preselected')
      if (i === menu.last_hovered) li.classList.add('hovered')
      ol.append(li)
    }
    if (menu.tag === GAME_MENU_TAG) this.addGameMenuRow(menu, ol, top)
    body.append(ol)
    el.append(body)
    // official menu.js update_more: `more` when the list overflows, else `alt_more`,
    // with XXX standing for the scroll position; measured once laid out and on scroll
    const more = h('div', { class: 'more hidden' })
    el.append(more)
    const updateMore = () => this.updateMore(body, more, menu)
    body.addEventListener('scroll', updateMore, { passive: true })
    requestAnimationFrame(updateMore)
    if (top) {
      this.menuEl = el
      this.menuTop = menu
      this.menuMore = updateMore
      this.hovered = menu.last_hovered
      if (menu.tag === GAME_MENU_TAG) this.seatGameMenu(menu)
      else this.seatArrowsHover(menu)
    }
    return el
  }

  /**
   * The pack's pages as tabs (pack-tabs.ts), across the top of crawl's menu
   * under its title: the bar names what the bumpers turn to, the keyboard
   * has Left and Right as the title says, and the mouse the tabs themselves.
   */
  private packTabs(strip: PackStrip): HTMLElement {
    const gd = this.hooks.gamedata()
    const tabs = h('div', { class: 'pack-tabs', role: 'tablist', 'aria-label': 'Pages' })
    strip.tabs.forEach((t, i) => {
      const current = i === strip.current
      const id = commandTileId(gd, t.tile)
      // an empty page stands, dimmed and inert, so the player knows it is there
      tabs.append(h('button', { type: 'button', role: 'tab', class: current ? 'current' : t.empty ? 'empty' : '', disabled: !!t.empty, 'aria-selected': String(current), 'aria-label': t.label, title: t.label, onclick: () => this.turnPack(strip, i) }, id === undefined ? null : tileCanvas(gd, [{ t: id }]), tabName(t.label)))
    })
    fitTabs(tabs)
    // the rest of crawl's title, at the far end: the keys that turn the page
    // (whole or not at all: cut short, it only says less than the bar does)
    if (strip.hint) {
      const hint = h('span', { class: 'pack-hint' }, strip.hint)
      tabs.append(hint)
      // measured once laid out (the menu may not be on the page yet) and again whenever the row resizes
      new ResizeObserver(() => {
        hint.style.visibility = hint.scrollWidth > hint.clientWidth ? 'hidden' : ''
      }).observe(hint)
    }
    return tabs
  }

  /** The top menu's cursor onto the row whose letter is `hotkey`, where there is one. */
  hoverHotkey(state: GameState, hotkey: number) {
    const menu = topMenu(state)
    if (!menu) return
    const at = menu.items.findIndex((it) => it?.hotkeys?.[0] === hotkey)
    if (at >= 0 && at !== menu.last_hovered) this.setHover(menu, at)
  }

  /** X's actions as tabs (action-tabs.ts), lit on `current`; a click turns to one as the bumpers do. */
  private actionStrip(current: ActionTabId): HTMLElement {
    const gd = this.hooks.gamedata()
    const tabs = h('div', { class: 'pack-tabs', role: 'tablist', 'aria-label': 'Actions' })
    for (const t of ACTION_TABS) {
      const on = t.id === current
      const id = commandTileId(gd, t.tile)
      tabs.append(h('button', { type: 'button', role: 'tab', class: on ? 'current' : '', 'aria-selected': String(on), 'aria-label': t.label, title: t.label, onclick: () => { if (!on) this.hooks.actionTab?.(t.id) } }, id === undefined ? null : tileCanvas(gd, [{ t: id }]), tabName(t.label)))
    }
    fitTabs(tabs)
    return tabs
  }

  /**
   * One of X's actions with no menu of crawl's up: the tab turned to has
   * nothing on it, and `text` is crawl's line saying so ("You don't know any
   * spells."), or the turn is under way and `text` is null (the menu left is
   * gone, the next not yet up). The frame stands where crawl's menu would,
   * with the same tabs, so turning past an empty one reads as a turn and
   * not as the menu going away. Opened again over itself it keeps its place.
   */
  showActionTabs(current: ActionTabId, text: string | null) {
    this.actionShown = current
    // the pad's buttons stand under the frame, as they do under crawl's menus (padPrompts)
    const kbd = h('div', { class: 'more kbd-only' }, h('kbd', null, '←'), ' ', h('kbd', null, '→'), ' Tabs · ', h('kbd', null, 'Esc'), ' Back')
    const parts = [this.actionStrip(current), h('div', { class: 'body' }, h('p', { class: 'action-empty' }, text ?? '\u00a0')), kbd]
    // under way, it keeps the height of the menu it stands in for, so a turn from one full tab to the next never shrinks the frame between
    const left = this.root.querySelector<HTMLElement>('.popup.menu.action-tabs:not([data-client])')
    const o = this.clientOverlay
    const el = o?.kind === 'actions' ? o.el : h('div', { class: 'popup menu game action-tabs' })
    if (text !== null) el.style.minHeight = ''
    else if (left) el.style.minHeight = `${left.getBoundingClientRect().height}px`
    if (o?.kind === 'actions') {
      el.replaceChildren(...parts)
      return
    }
    el.append(...parts)
    this.openClientOverlay('actions', el, [])
  }

  /** The tab the empty frame stands on (showActionTabs), which its bumpers turn from. */
  private actionShown: ActionTabId = 'spells'

  /** A tab clicked: crawl's Left or Right, once per page between. */
  private turnPack(strip: PackStrip, to: number) {
    for (const k of turnKeys(strip, to) ?? []) if ('key' in k) this.hooks.send(cm.key(k.key))
  }

  /**
   * An arrows-select menu up with nothing hovered: the cursor goes on its
   * first row. Without MF_INIT_HOVER (the inventory `i`, drop, pickup, the
   * one end.cc shows on death) crawl seats no hover, and a page change
   * (invent.cc `cycle_page`) can drop it again, so Enter selects nothing
   * (menu.cc `process_selection` keeps an empty selection's menu) and A had
   * nothing to take but the way out. Seated, A and Enter take the lit row.
   *
   * A page turned in the pack (invent.cc `cycle_page`) keeps the hover's
   * index from the page before, which can fall on a section header of the
   * new one ("Armour"): the cursor goes on the first row after it, or the
   * last row before when nothing follows.
   */
  private seatArrowsHover(menu: MenuState) {
    if (!(menu.flags & MenuFlag.ARROWS_SELECT) || this.hooks.watching()) return
    const hov = this.hoverable(menu)
    const at = menu.last_hovered
    if (at >= 0 && hov.includes(at)) return
    const row = at < 0 ? hov[0] : (hov.find((i) => i > at) ?? hov.at(-1))
    if (row !== undefined) this.setHover(menu, row, false, false)
  }

  /**
   * Orbrun's settings row on the game menu. It goes where the menu's own
   * options end — above the separator the server draws before Quit — and is
   * marked `extra` so the rows the server sent keep their indices.
   */
  private addGameMenuRow(menu: MenuState, ol: HTMLElement, top: boolean) {
    let at = menu.items.length
    for (let i = menu.items.length - 1; i > 0; i--) {
      if ((menu.items[i]?.level ?? 2) < 2) {
        at = i
        break
      }
    }
    const li = h('li', { class: 'level2 fg7 selectable extra' }, h('span', { class: 'tile-glyph' }, '\u2699'), h('span', null, GAME_MENU_ROW_TEXT))
    li.addEventListener('click', () => this.openGameMenuRow())
    ol.insertBefore(li, ol.children[at] ?? null)
    if (top) this.menuExtra = { at, el: li }
  }

  /**
   * The cursor on a game menu just built: a fresh one opens on the row it was
   * left on last time (the server seats its own hover on the first row,
   * MF_INIT_HOVER), a rebuild of the same one keeps where it is.
   */
  private seatGameMenu(menu: MenuState) {
    if (this.gameMenuFor === menu) {
      if (this.menuExtraOn) this.setExtraHover(true)
      return
    }
    this.gameMenuFor = menu
    this.menuExtraOn = false
    if (this.gameMenuLast === 'extra') this.setExtraHover(true)
    else if (this.gameMenuLast >= 0) this.setHover(menu, this.gameMenuLast)
  }

  /** Move the cursor onto Orbrun's row, or off it and back onto the server's. */
  private setExtraHover(on: boolean) {
    this.menuExtraOn = on
    if (on) {
      this.gameMenuLast = 'extra'
      this.menuFooterIndex = -1
      for (const f of this.menuFooter) f.el.classList.remove('hovered')
      this.menuBody()?.lis.forEach((li) => li.classList.remove('hovered'))
    }
    this.menuExtra?.el.classList.toggle('hovered', on)
  }

  /** Orbrun's row chosen: its settings open over the menu, which is still there behind them. */
  private openGameMenuRow() {
    this.setExtraHover(true)
    this.showSettings()
  }

  /**
   * Up or down between the server's rows and Orbrun's. The row is in the ring
   * where it is drawn, so the step onto it is the step that would cross it:
   * down off the last row above it, up off the first row below. True when the
   * cursor moved.
   */
  private extraStep(menu: MenuState, down: boolean): boolean {
    const extra = this.menuExtra
    if (!extra || menu !== this.menuTop) return false
    if (this.menuExtraOn) {
      const to = down ? nextHoverableItem(menu, false, extra.at, true) : nextHoverableItem(menu, true, extra.at - 1, true)
      if (to < 0) return true
      this.setHover(menu, to)
      return true
    }
    if (this.menuFooterIndex >= 0 || menu.last_hovered < 0) return false
    const from = menu.last_hovered
    if (down && from < extra.at) {
      const next = nextHoverableItem(menu, false, from)
      if (next >= 0 && next < extra.at) return false
    } else if (!down && from >= extra.at) {
      const prev = nextHoverableItem(menu, true, from)
      if (prev < 0 || prev >= extra.at) return false
    } else return false
    this.setExtraHover(true)
    return true
  }

  private updateMore(body: HTMLElement, more: HTMLElement, menu: MenuState) {
    const overflow = body.scrollHeight > body.clientHeight + 1
    let shown = overflow ? menu.more : menu.alt_more
    const end = body.scrollHeight - body.clientHeight
    let pct: string
    if (body.scrollTop === 0 || end <= 0) pct = 'top'
    else if (body.scrollTop >= end) pct = 'bot'
    else {
      pct = ((body.scrollTop * 100) / end).toFixed(0) + '%'
      if (pct.length === 2) pct = ' ' + pct
    }
    shown = (shown || '').replace(/XXX/, pct)
    more.innerHTML = formattedStringToHtml(shown)
    more.classList.toggle('hidden', shown.length === 0)
    if (menu === this.menuTop) this.markMoreSwitches(more, menu)
  }

  /**
   * The switches a more line prints (`[<w>!</w>] buy|examine items`), made
   * into targets the cursor can reach. The line is the server's own formatted
   * string, so the switches are found in its plain text and the rendered
   * nodes they cover are moved into a span of their own, colours and all.
   * Clicking one sends its key, as clicking a row sends the row's. Shared by
   * the menus and by the popups that print a more line of their own.
   */
  private hotSwitches(more: HTMLElement): MoreSwitchEl[] {
    const out: MoreSwitchEl[] = []
    const text = more.textContent || ''
    const switches = parseMoreSwitches(text)
    // last first: wrapping one leaves the offsets of those before it untouched
    for (let i = switches.length - 1; i >= 0; i--) {
      const sw = switches[i]
      const range = textRange(more, sw.start, sw.end)
      if (!range) continue
      const span = h('span', { class: 'more-hot', title: sw.label })
      span.append(range.extractContents())
      range.insertNode(span)
      span.addEventListener('click', () => this.sendMenuSwitch(sw.key))
      // where it stands in the line, which is laid out in columns (menu.cc `pad_more_with`): the cursor
      // moves over them as they are drawn, up and down between the lines and sideways along one
      const lineStart = text.lastIndexOf('\n', sw.start - 1) + 1
      out.unshift({ key: sw.key, label: sw.label, el: span, line: text.slice(0, lineStart).split('\n').length - 1, col: sw.start - lineStart })
    }
    return out
  }

  /**
   * The top menu's more-line switches: the tail of the ring the cursor walks,
   * on every menu (the inventory's `[Esc] exit`, the use-item menu's `[!]
   * read|quaff|evoke` and `[?] describe selected`, the shop's four). The line
   * is remeasured on every scroll, so the cursor's place in it is kept while
   * the menu stands.
   */
  private markMoreSwitches(more: HTMLElement, menu: MenuState) {
    if (this.menuFooterOf !== menu) {
      this.menuFooterOf = menu
      this.menuFooterIndex = -1
    }
    this.menuFooter = this.hotSwitches(more)
    if (this.menuFooterIndex >= this.menuFooter.length) this.menuFooterIndex = -1
    this.paintFooter()
  }

  /** The switches the top menu's more line prints now, in the order it prints them: the touch bar's top row (bindings.ts `touchLabels`). */
  menuSwitches(): Switch[] {
    if (this.crtFooter.length) return this.crtFooter.map((f) => ({ ...f.sw, ...switchLook(f.root, f.start, f.end, f.sw.key) }))
    if (!this.menuEl) return []
    const out: Switch[] = []
    // two keys for one switch (the spell list's `[!]/[I] toggle spell headers`) are one button, on the first key:
    // the first one's label is just the slash between them
    for (let i = 0; i < this.menuFooter.length; i++) {
      const f = this.menuFooter[i]
      const next = this.menuFooter[i + 1]
      const all = (el: HTMLElement, key: string) => switchLook(el, 0, el.textContent?.length ?? 0, key)
      if (f.label === '/' && next) out.push({ ...printedSwitch(f.key, next.label), ...all(f.el, f.key), wordHtml: all(next.el, next.key).wordHtml }), i++
      else out.push({ ...printedSwitch(f.key, f.label), ...all(f.el, f.key) })
    }
    return out
  }

  /**
   * The top popup's verbs and switches for the touch bar, less its list's
   * rows: a verb as the actions line prints it, its key in brackets on the
   * button, so the word goes without it ("(s)kill target" is `s` over "skill
   * target", "(=)adjust" `=` over "adjust").
   */
  popupSwitches(): Switch[] {
    const item = this.popupItem()
    return this.actions.filter((a) => !a.row).map((a) => ({ ...printedSwitch(a.key, a.label), ...(item ? { item } : {}), ...(a.el ? switchLook(a.el, 0, a.el.textContent?.length ?? 0, a.key) : {}) }))
  }

  /** the item a describe popup is of, as its header draws it, in the inventory's form (tileweb.cc `_send_item`) */
  private popupItem(): InvItem['tile'] | undefined {
    const d = this.popupTop?.type === 'describe-item' ? (this.popupTop.data as Record<string, unknown>) : null
    const refs = d && ((d.tiles as TileRef[] | undefined) ?? (d.tile ? [d.tile as TileRef] : undefined))
    return refs?.length ? refs.map((r) => (r.tex !== undefined ? { t: r.t, tex: r.tex, ...(r.ymax !== undefined ? { ymax: r.ymax } : {}) } : r.t)) : undefined
  }

  /** A touch button's switch: the top popup's own way of sending it where it has one, else as a menu's more line sends it. */
  sendSwitch(key: string) {
    const a = this.popupEl ? this.actions.find((x) => x.key === key && !x.row) : undefined
    if (a) a.send()
    else this.sendMenuSwitch(key)
  }

  /** A more-line switch: the key it prints, as the official client would send it. */
  sendMenuSwitch(key: string) {
    const code = moreSwitchKeycode(key)
    if (code) this.hooks.send(cm.key(code))
    else if (key.length === 1) this.hooks.send(cm.input(key))
  }

  /** One highlight at a time: the cursor is either on a row or on a more-line switch. */
  private paintFooter() {
    this.menuFooter.forEach((f, i) => f.el.classList.toggle('hovered', i === this.menuFooterIndex))
    this.menuExtra?.el.classList.toggle('hovered', this.menuExtraOn)
    const lis = this.menuBody()?.lis
    const row = this.menuFooterIndex < 0 && !this.menuExtraOn ? this.menuTop?.last_hovered ?? -1 : -1
    lis?.forEach((li, i) => li.classList.toggle('hovered', i === row))
  }

  /** Move the cursor onto a more-line switch (or, with -1, back to the row the server hovers). */
  private setFooterIndex(index: number) {
    this.menuFooterIndex = index
    this.paintFooter()
  }

  /**
   * menu.js handle_size_change: after a rebuild the page is kept (the memo
   * put it back) and the hover is only brought in when it fell off it; a hover
   * already on the page does not move the page (`set_hovered` returns early
   * for the same index).
   */
  private scrollHoverIntoView() {
    const menu = this.menuTop
    if (!menu) return
    const hover = menu.last_hovered
    if (hover >= 0) {
      const vis = this.menuVisible()
      if (hover < vis.first || hover > vis.last) this.snapInPage(menu, hover)
    }
    this.scheduleScrollSync()
  }

  /** The top menu's scrolling body and its rows. */
  private menuBody(): { body: HTMLElement; lis: HTMLElement[] } | null {
    const el = this.menuEl
    if (!el) return null
    const body = el.querySelector('.body') as HTMLElement | null
    if (!body) return null
    // Orbrun's own row (the game menu's settings) is not the server's: the rest line up with `menu.items`
    return { body, lis: (Array.from(body.querySelectorAll('li')) as HTMLElement[]).filter((li) => !li.classList.contains('extra')) }
  }

  /**
   * menu.js update_visible_indices: the first and last row shown in full. A
   * row whose top is at or below the body's top (within a pixel) starts the
   * page; the page ends before the first row whose bottom goes past the
   * body's bottom.
   */
  private menuVisible(): Visible {
    const mb = this.menuBody()
    const n = mb ? mb.lis.length : 0
    const vis: Visible = { first: 0, last: Math.max(0, n - 1) }
    if (!mb || !n) return vis
    const rect = mb.body.getBoundingClientRect()
    const top = rect.top
    const bottom = rect.bottom
    let i = 0
    for (; i < n; i++) {
      if (mb.lis[i].getBoundingClientRect().top + 1 >= top) {
        vis.first = i
        break
      }
    }
    for (; i < n; i++) {
      if (mb.lis[i].getBoundingClientRect().bottom - 1 >= bottom) break
      vis.last = i
    }
    return vis
  }

  /**
   * menu.js scroll_to_item / scroll_bottom_to_item: put row `index` at the
   * top of the page (with the header right above it, if any), or its bottom
   * at the bottom of the page.
   */
  private menuScrollTo(menu: MenuState, index: number, anchor: 'top' | 'bottom') {
    const mb = this.menuBody()
    if (!mb || !mb.lis.length) return
    index = Math.max(0, Math.min(index, mb.lis.length - 1))
    if (anchor === 'top' && index > 0 && (menu.items[index - 1]?.level ?? 2) < 2) index--
    const li = mb.lis[index]
    const liRect = li.getBoundingClientRect()
    // measured from the first row, as menu.js does from its container's first child: a row
    // put at the top sits where the first row sits with nothing scrolled, under the same inset
    const firstRect = mb.lis[0].getBoundingClientRect()
    const y = liRect.top - firstRect.top
    const inset = firstRect.top - mb.body.getBoundingClientRect().top + mb.body.scrollTop
    mb.body.scrollTop = anchor === 'top' ? Math.max(0, y) : Math.max(0, y + liRect.height + 2 * inset - mb.body.clientHeight)
    this.scheduleScrollSync()
  }

  /** menu.js snap_in_page: scroll only as far as needed to show the hover (and a header over it). */
  private snapInPage(menu: MenuState, index: number) {
    const mb = this.menuBody()
    if (!mb || index < 0 || index >= mb.lis.length) return
    const vis = this.menuVisible()
    if (index <= vis.first) this.menuScrollTo(menu, index, 'top')
    else if (index >= vis.last) this.menuScrollTo(menu, index, 'bottom')
  }

  /** menu.js update_server_scroll (debounced 100 ms as there): tell the server what page we show. */
  private scheduleScrollSync() {
    if (this.scrollTimer) return
    this.scrollTimer = window.setTimeout(() => {
      this.scrollTimer = null
      if (!this.menuEl) return
      const vis = this.menuVisible()
      if (!this.hooks.watching()) this.hooks.send(cm.menuScroll(vis.first, vis.last, this.hovered))
    }, 100)
  }

  /**
   * menu.js set_hovered: move the hover class and tell the server, only when
   * the hover changes and the row can take it. `snap` scrolls the row into
   * the page (off for the line scrolls, which already chose the page).
   */
  private setHover(menu: MenuState, index: number, mouse = false, snap = true) {
    if (index >= menu.items.length) index = Math.max(0, menu.items.length - 1)
    const lis = this.menuBody()?.lis
    const paint = () => {
      // the cursor is on a row again: the more line's switches and Orbrun's own row drop their highlight
      this.menuFooterIndex = -1
      for (const f of this.menuFooter) f.el.classList.remove('hovered')
      if (this.menuExtraOn) this.setExtraHover(false)
      lis?.forEach((li, i) => li.classList.toggle('hovered', i === menu.last_hovered))
    }
    if (menu.tag === GAME_MENU_TAG && index >= 0) this.gameMenuLast = index
    if (index === menu.last_hovered && (index < 0 || itemSelectable(menu, index) || this.padHoverable(menu, index))) {
      paint()
      return
    }
    if (index < 0 || itemSelectable(menu, index) || this.padHoverable(menu, index)) {
      this.hovered = index
      menu.last_hovered = index
      paint()
      if (index >= 0 && snap) this.snapInPage(menu, index)
      this.hooks.send(cm.menuHover(index, mouse))
      this.scheduleScrollSync()
    }
  }

  /** The pad also hovers the rows of an arrows-select menu that print no hotkey, so A can send Enter on them. */
  private padHoverable(menu: MenuState, index: number): boolean {
    const it = menu.items[index]
    return !!it && (it.level ?? 2) === 2 && !!(menu.flags & MenuFlag.ARROWS_SELECT)
  }

  private hoverable(menu: MenuState): number[] {
    const out: number[] = []
    for (let i = 0; i < menu.items.length; i++) if (itemSelectable(menu, i) || this.padHoverable(menu, i)) out.push(i)
    return out
  }

  /**
   * A keyboard key while a server menu is up, past the ones that are the
   * pad's buttons (bindings.ts `screenKey`: Enter, Escape, Space, the arrows
   * go down the pad's path): menu.js menu_keydown_handler /
   * menu_keypress_handler's paging keys (PageUp, Home, `<`, Shift+arrows),
   * which the official client runs before anything reaches the server, and
   * the letter of Orbrun's own row on the game menu, which reaches it from
   * anywhere as a server row's hotkey does. Returns true when the key was the
   * menu's (consumed); false leaves it raw, exactly as there.
   */
  menuKey(state: GameState, ev: NavKeyLike): boolean {
    const menu = topMenu(state)
    // a menu a `ui_cutoff` hid takes no keys (menu.js menu_keydown_handler: the top popup `:hidden` returns)
    if (!menu || menu.hidden || menu.type === 'crt' || menu !== this.menuTop) return false
    if (this.menuExtra && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && ev.key === GAME_MENU_ROW_KEY) {
      this.openGameMenuRow()
      return true
    }
    const intent = menuKeyIntent(menu, ev)
    if (!intent) return false
    this.menuNavigate(menu, intent)
    return true
  }

  /** The navigation itself, shared by the keyboard and the pad's bumpers. */
  private menuNavigate(menu: MenuState, key: MenuNavKey) {
    const n = menu.items.length
    const arrows = menuClientHover(menu)
    switch (key) {
      case 'up':
      case 'down': {
        const down = key === 'down'
        if (this.extraStep(menu, down)) break
        if (this.menuFooterStep(menu, down ? 'down' : 'up')) break
        if (menu.last_hovered < 0) {
          // the menu opened without a hover (no MF_INIT_HOVER): seat the cursor at
          // the near end of the ring rather than letting the key fall on the floor
          const hov = this.hoverable(menu)
          if (!hov.length) {
            // nothing on this menu can take a cursor (a list of text): the arrows scroll it
            this.menuNavigate(menu, down ? 'lineDown' : 'lineUp')
            break
          }
          if (!down && this.menuFooter.length) this.enterFooter('up')
          else this.setHover(menu, down ? hov[0] : hov[hov.length - 1])
          break
        }
        // cycle_hover
        const next = nextHoverableItem(menu, !down, menu.last_hovered)
        if (next !== -1) this.setHover(menu, next)
        break
      }
      case 'lineUp':
      case 'lineDown': {
        if (n <= 0) break
        const vis = this.menuVisible()
        this.menuScrollTo(menu, key === 'lineUp' ? lineUpTarget(vis) : lineDownTarget(menu, vis), 'top')
        const snap = snapHoverTarget(menu, this.menuVisible())
        if (snap >= 0) this.setHover(menu, snap, false, false)
        break
      }
      case 'pageUp':
      case 'pageDown': {
        // paging
        if (n === 0) break
        const vis = this.menuVisible()
        if (arrows && menu.last_hovered < 0) {
          menu.last_hovered = vis.first
          this.hovered = vis.first
        }
        const adjust = menu.last_hovered >= 0
        let rel = relativeHover(menu, vis)
        if (key === 'pageUp') {
          // at the top already: no scroll, the hover goes to the top of the page
          if (vis.first === 0) rel = 0
          else this.menuScrollTo(menu, vis.first, 'bottom')
        } else if (vis.last === n - 1) rel = -1
        else this.menuScrollTo(menu, vis.last, 'top')
        if (adjust) {
          const target = relativeHoverTarget(menu, this.menuVisible(), rel)
          if (target >= 0) this.setHover(menu, target)
        }
        break
      }
      case 'home': {
        this.menuScrollTo(menu, 0, 'top')
        if (arrows) {
          const t = nextHoverableItem(menu, false, 0, true)
          if (t >= 0) this.setHover(menu, t)
        }
        break
      }
      case 'end': {
        this.menuScrollTo(menu, n - 1, 'bottom')
        if (n > 0 && arrows) {
          const t = nextHoverableItem(menu, true, n - 1, true)
          if (t >= 0) this.setHover(menu, t)
        }
        break
      }
    }
    this.scheduleScrollSync()
  }

  /**
   * A step of the cursor on or onto the more line's switches, which are laid
   * out as they are drawn: lines of columns (the shop's `[Esc] exit` over its
   * `[/] sort`, `[!] buy|examine items` beside it). On them, up and down go
   * to the nearest switch on the line above or below, and left and right
   * along the line, then on into the next column over, on whatever line it
   * has a switch. Off the top line up goes back to the last row; off the
   * bottom line down comes round to the first (rows and switches make one
   * ring, whatever the menu's WRAP flag says: a screen this short is quicker
   * walked round than back up). From the rows, down off the last lands on the
   * top line's first switch and up off the first on the bottom line's.
   * True when the cursor moved, or the step was the switches' to refuse;
   * false leaves it to the rows.
   */
  private menuFooterStep(menu: MenuState, dir: 'up' | 'down' | 'left' | 'right'): boolean {
    const foot = this.menuFooter
    if (!foot.length) return false
    const i = this.menuFooterIndex
    const slots = foot.map((f) => ({ row: f.line, col: f.col }))
    if (i >= 0) {
      // sideways: along the line, and past its end into the next column over, whatever line holds it
      // (the shop's `[/] sort`, alone on its line, goes right to `[!] buy|examine items` above)
      const sideways = dir === 'left' || dir === 'right'
      const next = focusStep(slots, i, dir) ?? (sideways ? focusStep(slots, i, dir, { columns: true }) : null)
      if (next !== null) {
        this.setFooterIndex(next)
        return true
      }
      // sideways with no column further that way: nowhere to go, and the rows' left and right are the server's
      if (sideways) return true
      // off the switches: round to the first row, or back up to the last
      this.setFooterIndex(-1)
      const row = nextHoverableItem(menu, dir === 'up', dir === 'down' ? 0 : menu.items.length - 1, true)
      if (row >= 0) this.setHover(menu, row)
      return true
    }
    if (dir === 'left' || dir === 'right' || menu.last_hovered < 0) return false
    // cycle_hover has nowhere left to go: the cursor steps off the rows onto the more line
    const next = nextHoverableItem(menu, dir === 'up', menu.last_hovered)
    if (next !== -1 && next !== menu.last_hovered) return false
    this.enterFooter(dir)
    return true
  }

  /** Onto the more line from the rows: down lands on its top line's first switch, up on its bottom line's. */
  private enterFooter(dir: 'up' | 'down') {
    const foot = this.menuFooter
    const lines = foot.map((f) => f.line)
    const line = dir === 'down' ? Math.min(...lines) : Math.max(...lines)
    this.setFooterIndex(foot.reduce((best, f, k) => (f.line === line && (best < 0 || f.col < foot[best].col) ? k : best), -1))
  }

  /** Gamepad menu operations. */
  menuOp(state: GameState, op: string) {
    const menu = topMenu(state)
    if (!menu) return
    const arrows = !!(menu.flags & MenuFlag.ARROWS_SELECT)
    const multi = !!(menu.flags & MenuFlag.MULTISELECT)
    // the server's WRAP flag decides whether hover wraps at the ends (menu.js:353)
    const wrap = !!(menu.flags & MenuFlag.WRAP)
    const hov = this.hoverable(menu)
    const cur = hov.indexOf(this.hovered)
    switch (op) {
      case 'next': {
        if (this.extraStep(menu, true)) break
        if (this.menuFooterStep(menu, 'down')) break
        if (!hov.length) return this.hooks.send(cm.key(Keys.CK_DOWN))
        const n = cur < 0 ? 0 : cur + 1 < hov.length ? cur + 1 : wrap ? 0 : cur
        this.setHover(menu, hov[n])
        break
      }
      case 'prev': {
        if (this.extraStep(menu, false)) break
        if (this.menuFooterStep(menu, 'up')) break
        if (!hov.length) return this.hooks.send(cm.key(Keys.CK_UP))
        const n = cur < 0 ? hov.length - 1 : cur > 0 ? cur - 1 : wrap ? hov.length - 1 : 0
        this.setHover(menu, hov[n])
        break
      }
      case 'left':
      case 'right':
        // on the more line's switches they walk them; on the rows they are the keyboard's:
        // raw, as menu.js leaves them (CMD_MENU_LEFT / RIGHT on the server:
        // the inventory's category pages, invent.cc InvMenu::process_command `cycle_page`; elsewhere
        // `cycle_mode`, the `!` toggle)
        if (this.menuFooterIndex >= 0) this.menuFooterStep(menu, op)
        else this.hooks.send(cm.key(op === 'left' ? Keys.CK_LEFT : Keys.CK_RIGHT))
        break
      case 'sectionNext':
      case 'sectionPrev': {
        // menu.cc cycle_headers, both ways, on the client's hover; a menu without sections pages instead
        if (!menuHasSections(menu)) {
          this.menuNavigate(menu, op === 'sectionNext' ? 'pageDown' : 'pageUp')
          break
        }
        const vis = this.menuVisible()
        const header = cycleHeadersTarget(menu, op === 'sectionNext', vis)
        if (header < 0) break
        if (!arrows || header < vis.first || header > vis.last) this.menuScrollTo(menu, header, 'top')
        if (arrows) {
          // set_hovered on the header, then cycle_hover to the first row it heads
          const t = nextHoverableItem(menu, false, header, true)
          if (t >= 0) this.setHover(menu, t)
        }
        this.scheduleScrollSync()
        break
      }
      case 'pageNext':
        // the page turns on the client, as PgDn does on a keyboard (the server cannot scroll our list)
        this.menuNavigate(menu, 'pageDown')
        break
      case 'pagePrev':
        this.menuNavigate(menu, 'pageUp')
        break
      case 'first':
        this.menuNavigate(menu, 'home')
        if (hov.length && this.hovered !== hov[0]) this.setHover(menu, hov[0])
        break
      case 'last':
        this.menuNavigate(menu, 'end')
        if (hov.length && this.hovered !== hov[hov.length - 1]) this.setHover(menu, hov[hov.length - 1])
        break
      case 'select': {
        if (this.menuExtraOn) {
          this.openGameMenuRow()
          break
        }
        if (this.menuFooterIndex >= 0) {
          this.sendMenuSwitch(this.menuFooter[this.menuFooterIndex].key)
          break
        }
        const hk = menu.items[this.hovered]?.hotkeys?.[0]
        // what a click on the row does (renderMenu): an arrows menu acts on its hover, Space marking on a
        // multiselect (the shop's marks too) and Enter taking it on the rest. A single-select arrows menu with
        // no row under the cursor (seatArrowsHover seats one wherever there is a row) has nothing to take:
        // Enter is the server's no-op there (menu.cc CMD_MENU_SELECT), so A leaves as Esc does
        if (arrows && !multi && this.hovered < 0) this.hooks.send(cm.key(27))
        else if (arrows) this.hooks.send(cm.key(multi ? 32 : 13))
        else if (hk !== undefined) this.hooks.send(cm.key(hk))
        else this.hooks.send(cm.key(13))
        break
      }
      case 'altSelect': {
        // the hovered row's letter, shifted: `A`..`Z` put a shop item on the shopping list
        const hk = menu.items[this.hovered]?.hotkeys?.[0]
        if (hk !== undefined && hk >= 97 && hk <= 122) this.hooks.send(cm.key(hk - 32))
        break
      }
      case 'examine': {
        // the hovered row described where it stands: menu.js item_click_handler's right click on an
        // arrows-select row, `text_input` `'` (cmd-keys.h: `'` and `\\` are CMD_MENU_EXAMINE in the menu
        // keymap; menu.cc process_command examines `last_hovered`). The spell, ability and item menus
        // answer it whatever their `[?]` mode is, so the toggle is never needed. A menu without
        // arrows-select drops a plain `menu_hover` (Menu::set_hovered keeps the hover only when
        // forced), so the mouse form goes first there; the more line's switches and Orbrun's own
        // row have nothing to describe
        if (this.menuExtraOn || this.menuFooterIndex >= 0 || this.hovered < 0) break
        if (!menu.items[this.hovered]?.hotkeys?.length) break
        if (!arrows) this.hooks.send(cm.menuHover(this.hovered, true))
        this.hooks.send(cm.textInput("'"))
        break
      }
      case 'toggle':
        this.hooks.send(cm.key(32))
        break
      case 'cancel':
        this.hooks.send(cm.key(27))
        break
    }
  }

  // ----------------------------------------------------------------- popups

  private renderPopup(state: GameState, p: Popup, top: boolean): HTMLElement {
    const d = p.data as Record<string, unknown>
    const gd = this.hooks.gamedata()
    const el = h('div', { class: 'popup type-' + p.type })
    const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
    const acts: PopupAction[] = []
    const header = (title: string, tile?: TileRef | TileRef[], colour?: number) => {
      const tiles = tile ? (Array.isArray(tile) ? tile : [tile]) : []
      if (!title && !tiles.length) return
      const hd = h('div', { class: 'header' })
      if (tiles.length) hd.append(tileCanvas(gd, tiles, 2))
      hd.append(h('span', { class: colour === undefined ? '' : 'fg' + colour, html: formattedStringToHtml(title) }))
      el.append(hd)
    }
    // the describe popups' actions line: clickable, and offered to the pad in order
    // focusables in visual order: spells, then the pane switch, then the verbs on one row
    let newgame: { screen: string; initial: number; force: boolean } | undefined
    const items: Focusable[] = []
    let row = 0
    /**
     * Where the cursor starts: on the first of crawl's own verbs (the actions
     * line: "(p)ut on, (d)rop, ..."), which is what the screen is for, or on
     * nothing, so A and Enter close it as crawl's Enter does, and the first
     * move lights the first stop. What is lit is what A does.
     */
    let initial = -1
    const actions = (text: string, lit = true) => {
      if (!text) return
      const a = h('div', { class: 'actions', html: clickifyActions(text) })
      const spans = Array.from(a.querySelectorAll('[data-hotkey]')) as HTMLElement[]
      const parsed = parseActions(text)
      if (lit && initial < 0 && spans.length) initial = items.length
      const r = row++
      spans.forEach((sp, i) => {
        const key = sp.dataset.hotkey || ''
        const send = () => this.hooks.send(cm.input(key))
        sp.addEventListener('click', send)
        items.push({ label: parsed[i]?.label || key, el: sp, activate: send, row: r, col: i, id: 'act:' + key })
      })
      el.append(a)
      for (const x of parsed) acts.push({ key: x.key, label: x.label, send: () => this.hooks.send(cm.input(x.key)) })
    }
    /**
     * The pane switch is one row of the popup, and the row is the whole list
     * ("Description | Quote"). The chip wears that list, not the pane the
     * press would land on: a hint that read "Quote" would name half of what
     * the cursor is sitting on, and would rename itself on every press.
     */
    const paneAction = (key: string, names: string[], foot: HTMLElement) => {
      if (names.length < 2) return
      const label = names.join(' | ')
      const send = () => this.hooks.send(cm.input(key))
      acts.push({ key, label, send })
      foot.classList.add('pane-switch')
      foot.addEventListener('click', send)
      items.push({ label, el: foot, activate: send, row: row++, id: 'pane' })
    }
    /** The pane names behind the key that cycles them, in cyan, as the official templates print them; the current one bright. */
    const paneFooter = (names: string[], cur: number, extra = '') => {
      const foot = h('div', { class: 'footer', html: '[<b class="fg3">!</b>]:&nbsp;' + names.map((n, i) => (i === cur ? `<b class="fg15">${n}</b>` : n)).join(' | ') + extra })
      el.append(foot)
      return foot
    }
    /**
     * A describe popup's scrolling body. The server marks where the spell list
     * belongs with SPELLSET_PLACEHOLDER (official _fmt_spellset_html), so the
     * list sits inside the body's text, not after it, and scrolls with it. An
     * item's spells wear their own colour, a monster's do not (_fmt_spells_list
     * takes `colour` false for monsters).
     */
    const describeBody = (text: string, books: SpellBook[] = [], colour = false) => {
      const body = h('div', { class: 'body' })
      const parts = text.split('SPELLSET_PLACEHOLDER')
      body.append(h('div', { html: fmtBody(parts[0]) }))
      if (books.length) {
        body.append(this.spellset(books, items, () => row++, colour))
        for (const b of books) for (const s of b.spells) acts.push({ key: s.letter, label: formattedStringToText(s.title), send: () => this.hooks.send(cm.textInput(s.letter)), row: true })
      }
      if (parts.length > 1) body.append(h('div', { html: fmtBody(parts.slice(1).join('')) }))
      el.append(body)
      return body
    }
    const spellsOf = (v: unknown): SpellBook[] => (Array.isArray(v) && v.length ? (v as SpellBook[]) : [])
    switch (p.type) {
      case 'formatted-scroller': {
        // the character overview (`%`, output.cc `print_overview_screen`) is "resists": styles.css dims the world behind it
        if (str('tag')) el.dataset.tag = str('tag')
        header(str('title'))
        const text = typeof p.state.text === 'string' ? (p.state.text as string) : str('text')
        // the overview is crawl's eighty-column console screen: its tables and lists kept fit for a narrow popup
        el.append(h('div', { class: 'body', html: str('tag') === 'resists' ? consoleHtml(text) : formattedStringToHtml(text) }))
        if (str('more')) el.append(h('div', { class: 'more', html: formattedStringToHtml(str('more')) }))
        // the keys a scroller answers to but never prints: a row of them, so the pad has them; they are
        // the reader's to go to, not what the screen is for, so nothing is lit on them at first
        actions(scrollerActions(str('tag'), text, str('text')), false)
        break
      }
      case 'describe-spell': {
        // official: desc.desc is the text; the template's action shows when can_mem
        header(str('title'), d.tile as TileRef | undefined)
        el.append(h('div', { class: 'body', html: spellDescHtml(str('desc') || str('body')) }))
        if (d.can_mem) actions('(M)emorise this spell.')
        break
      }
      case 'describe-item':
      case 'describe-cards':
      case 'describe-generic': {
        header(str('title'), (d.tiles as TileRef[]) || (d.tile as TileRef | undefined))
        describeBody(str('body') + (p.type === 'describe-generic' ? str('footer') : ''), spellsOf(d.spellset), true)
        // crawl's "(press '!' for details)" on gear that changes spell failure (and, on trunk, on a skill's
        // description) turns the body to the spells' rates and back (describe.cc describe_item_popup and
        // show_description, the body arriving as describe-spell-success); the official client leaves it to the
        // keyboard, so here it is a pane switch like a monster's, for the pad and touch too
        if (p.type !== 'describe-cards') {
          const text = formattedStringToText(str('body'))
          const onRates = /^\s*If you [^,\n]+ this (item|skill), your spell failure would/.test(text)
          if (onRates || text.includes("press '!' for details")) {
            const names = ['Description', 'Spell failure']
            paneAction('!', names, paneFooter(names, onRates ? 1 : 0))
          }
        }
        actions(str('actions'))
        break
      }
      case 'describe-feature-wide': {
        for (const f of (d.feats as { title: string; body: string; quote?: string; tile?: TileRef }[]) || []) {
          const hd = h('div', { class: 'header' })
          if (f.tile) hd.append(tileCanvas(gd, [f.tile], 2))
          hd.append(h('span', null, f.title))
          el.append(hd)
          if (f.body !== f.title) el.append(h('div', { class: 'body', html: formattedStringToHtml(f.body + (f.quote ? '\n\n' + f.quote : '')) }))
        }
        actions(str('actions'))
        break
      }
      case 'describe-monster':
      case 'describe-god': {
        // a god comes with its own tile and is named by `name` in its colour; a monster is
        // drawn from its foreground tile id (and doll or mcache parts) and named by `title`
        if (p.type === 'describe-god') header(str('name') || str('title'), d.tile as TileRef | undefined, typeof d.colour === 'number' ? (d.colour as number) : undefined)
        else header(str('title'), monsterTiles(gd, d))
        const pane = typeof p.state.pane === 'number' ? (p.state.pane as number) : 0
        let panes: string[]
        let names: string[]
        if (p.type === 'describe-monster') {
          // official: the status and quote panes exist only when non-empty
          panes = [str('body')]
          names = ['Description']
          if (str('status')) {
            panes.push(str('status'))
            names.push('Status')
          }
          if (str('quote')) {
            panes.push(str('quote'))
            names.push('Quote')
          }
        } else {
          // a god sends no `body`: the overview is its description, its title and favour,
          // and the list of powers it grants (ui-layouts.js describe_god)
          panes = ['', str('powers'), str('wrath')]
          names = ['Overview', 'Powers', 'Wrath']
          if (str('extra')) {
            panes.push(str('extra'))
            names.push('Extra')
          }
        }
        const cur = Math.min(pane, panes.length - 1)
        if (p.type === 'describe-god') el.append(godPane(d, cur))
        else describeBody(panes[cur] || '', cur === 0 ? spellsOf(d.spellset) : [])
        const prompt = typeof p.state.prompt === 'string' ? '<br>' + formattedStringToHtml(p.state.prompt as string) : ''
        if (p.type === 'describe-god') {
          const foot = this.godFooter(names, cur, d.is_altar ? str('service_fee') : null, items, row++, prompt)
          el.append(foot.el)
          // at an altar, joining is what the screen is for
          if (foot.join >= 0) initial = foot.join
          actions(str('actions'))
          break
        }
        // '!' cycles panes (ui-layouts.js)
        paneAction('!', names, paneFooter(names, cur, prompt))
        actions(str('actions'))
        break
      }
      case 'version':
      case 'game-over': {
        header(str('title'), d.tile as TileRef | undefined)
        el.append(h('div', { class: 'body', html: fmtBody(str('body') || str('information') || '') }))
        if (str('features')) el.append(h('div', { class: 'body', html: fmtBody(str('features')) }))
        break
      }
      case 'progress-bar': {
        const status = typeof p.state.status === 'string' ? (p.state.status as string) : str('status')
        const bar = typeof p.state.bar_text === 'string' ? (p.state.bar_text as string) : str('bar_text')
        header(str('title'))
        el.append(h('div', { class: 'body', html: formattedStringToHtml(bar) + '<br>' + escapeHtml(status) }))
        break
      }
      case 'seed-selection': {
        // the field is driven by the matching init_input (type 'seed-selection'), wired in update()
        header(str('title'))
        el.append(h('div', { class: 'body', html: str('body') }))
        const input = h('input', { class: 'text', type: 'text', placeholder: 'seed (digits)', disabled: true })
        // the buttons' words are the chips' words: one name each, so a hint never
        // says something the button does not
        const CLEAR = 'Clear'
        const DAILY = "Today's daily seed"
        const clearBtn = h('button', { class: 'btn' }, '[-] ' + CLEAR)
        const daily = h('button', { class: 'btn' }, '[d] ' + DAILY)
        clearBtn.addEventListener('click', () => this.hooks.send(cm.key(45)))
        daily.addEventListener('click', () => this.hooks.send(cm.key(100)))
        el.append(h('div', { class: 'footer seed-input' }, h('span', null, 'Enter seed: '), input, clearBtn, daily))
        el.append(h('div', { class: 'footer', html: str('footer') }))
        this.seedInput = input
        acts.push({ key: '-', label: CLEAR, send: () => this.hooks.send(cm.key(45)) })
        acts.push({ key: 'd', label: DAILY, send: () => this.hooks.send(cm.key(100)) })
        acts.push({ key: '?', label: 'Help', send: () => this.hooks.send(cm.key(63)) })
        // the field opens the keyboard; the buttons send their keys
        const r = row++
        items.push({ label: 'Type seed', el: input, activate: () => this.oskOp('shift'), row: r, col: 0, id: 'seed' })
        items.push({ label: CLEAR, el: clearBtn, activate: () => this.hooks.send(cm.key(45)), row: r, col: 1, id: 'clear' })
        items.push({ label: DAILY, el: daily, activate: () => this.hooks.send(cm.key(100)), row: r, col: 2, id: 'daily' })
        break
      }
      case 'msgwin-get-line': {
        header(str('prompt'))
        break
      }
      case 'newgame-choice':
        el.classList.add('newgame')
        newgame = this.renderNewgame(el, d, p, items)
        break
      case 'newgame-random-combo': {
        header(str('prompt'), undefined)
        if (Array.isArray(d.doll)) el.querySelector('.header')?.prepend(tileCanvas(gd, (d.doll as [number, number][]).map((x) => ({ t: x[0], tex: 3, ymax: x[1] })), 2))
        el.append(h('div', { class: 'body' }, 'Do you want to play this combination?'))
        // newgame.cc _prompt_choose_random: Y plays it, n rolls again, q quits. The
        // three answers are the popup's rows, so the cursor walks them like any other
        actions('(Y)es, (n)o, (q)uit')
        break
      }
      default:
        header(str('title') || p.type)
        el.append(h('div', { class: 'body', html: fmtBody(str('body') || str('text') || JSON.stringify(d).slice(0, 500)) }))
    }
    // the more line a popup prints (the formatted scroller's) is walkable too: its
    // switches are a row of the cursor's ring, as a menu's more line is (markMoreSwitches)
    const moreEl = el.querySelector('.more') as HTMLElement | null
    if (moreEl) {
      // the switches as they are drawn: a row of the cursor's per line, in their columns
      const r = row
      const sws = this.hotSwitches(moreEl)
      for (const sw of sws) {
        const send = () => this.sendMenuSwitch(sw.key)
        items.push({ label: sw.label, el: sw.el, activate: send, row: r + sw.line, col: sw.col, id: 'more:' + sw.key })
        acts.push({ key: sw.key, label: sw.label, send, el: sw.el })
      }
      row += Math.max(0, ...sws.map((sw) => sw.line)) + 1
    }
    if (top) {
      this.actions = acts
      this.popupEl = el
      this.popupTop = p
      // ui-layouts.js scroller_onscroll: a formatted scroller tells the server where it is, 100 ms after the wheel stops
      if (p.type === 'formatted-scroller') {
        const body = this.scrollBodyOf(el)
        body?.addEventListener(
          'scroll',
          () => {
            if (this.scrollerFromServer || this.scrollerTimer) return
            this.scrollerTimer = window.setTimeout(() => this.reportScrollerScroll(), 100)
          },
          { passive: true },
        )
      }
      if (newgame) this.registerFocus(newgame.screen, items, { pageRows: NEWGAME_PAGE_ROWS }, newgame.initial, newgame.force)
      // a popup of its own: a redraw of it keeps the cursor, the next one (another god's) starts where it should
      else this.registerFocus('popup:' + p.type + ':' + this.popupId(p), items, {}, initial)
    }
    return el
  }

  /**
   * A god's footer (ui-layouts.js describe_god: "!/^: Overview | Powers |
   * Wrath", and at an altar "J/Enter: join religion"). The pane names are one
   * stop, as a monster's are (`paneAction`): A turns to the next pane, and a
   * click on a name goes straight to it. Joining is a stop of its own, and
   * where the cursor starts (`join`, -1 away from an altar). `fee` is null
   * away from an altar.
   */
  private godFooter(names: string[], cur: number, fee: string | null, items: Focusable[], row: number, prompt: string): { el: HTMLElement; join: number } {
    const foot = h('div', { class: 'footer', html: '<b class="fg3">!</b>/<b class="fg3">^</b>:&nbsp;' })
    const panes = h('span', { class: 'pane-switch' })
    names.forEach((n, i) => {
      if (i) panes.append(' | ')
      const sp = i === cur ? h('b', { class: 'fg15' }, n) : h('span', null, n)
      sp.addEventListener('click', (ev) => {
        ev.stopPropagation()
        for (let k = (i - cur + names.length) % names.length; k > 0; k--) this.hooks.send(cm.input('!'))
      })
      panes.append(sp)
    })
    foot.append(panes)
    const next = () => this.hooks.send(cm.input('!'))
    items.push({ label: names.join(' | '), el: panes, activate: next, row, col: 0, id: 'panes' })
    let join = -1
    if (fee !== null) {
      foot.append('\u00a0\u00a0')
      const el = h('span', { html: '<b class="fg3">J</b>/<b class="fg3">Enter</b>: join religion' + escapeHtml(fee) })
      const send = () => this.hooks.send(cm.key(Keys.ENTER))
      el.addEventListener('click', send)
      foot.append(el)
      join = items.length
      items.push({ label: GOD_JOIN, el, activate: send, row, col: 1, id: 'join' })
    }
    if (prompt) foot.insertAdjacentHTML('beforeend', prompt)
    return { el: foot, join }
  }

  private spellset(books: SpellBook[], items: Focusable[], nextRow: () => number, colour = false): HTMLElement {
    const c = h('div', { class: 'spellset' })
    const gd = this.hooks.gamedata()
    const gui = gd?.enums?.texture?.GUI
    for (const book of books) {
      if (book.label && book.label.trim()) c.append(h('div', { html: formattedStringToHtml(book.label) }))
      const ol = h('ol')
      // the list lays its entries two to a line (styles.css .spellset li: 50% each), so a pair
      // shares one focus row and left / right cross between them, as up / down walk the lines
      let pairRow = 0
      book.spells.forEach((s, i) => {
        if (i % 2 === 0) pairRow = nextRow()
        const li = h('li', { class: 'selectable' + (colour && s.colour !== undefined ? ' fg' + s.colour : '') })
        // official _fmt_spells_list: the spell's own icon from the GUI texture, then its
        // letter and title, then the effect and range as the server coloured them (a range
        // the player is already inside comes through in red)
        if (typeof s.tile === 'number' && typeof gui === 'number') li.append(tileCanvas(gd, [{ t: s.tile, tex: gui }]))
        li.append(
          h('span', { class: 'title', html: formattedStringToHtml(`${s.letter} - ${s.title}`) }),
          h('span', { class: 'effect', html: formattedStringToHtml(s.effect || '') }),
          h('span', { class: 'range', html: formattedStringToHtml(s.range_string || s.range || '') }),
        )
        // official: a click sends the letter as text input
        const send = () => this.hooks.send(cm.textInput(s.letter))
        li.addEventListener('click', send)
        const item: Focusable = { label: formattedStringToText(s.title), el: li, activate: send, row: pairRow, col: i % 2, id: 'spell:' + s.letter }
        items.push(item)
        ol.append(li)
      })
      c.append(ol)
    }
    return c
  }

  /**
   * The new-game screens (species, background, weapon): the server's
   * `OuterMenu` grids as buttons. The cursor is ours and moves at once; each
   * move tells the server with `outer_menu_focus`, exactly what the official
   * client sends when the mouse enters a button (ui-layouts.js
   * `focus_button`), and the server keeps its own focus in step. It answers
   * with a `ui-state` carrying `button_focus` and `from_client`; a
   * `button_focus` it moved itself (a new screen, a raw hotkey) re-seats the
   * cursor, an echo of ours does not (`newgame_choice_update` ignores those
   * too). The description under the grid follows the cursor.
   */
  private renderNewgame(el: HTMLElement, d: Record<string, unknown>, p: Popup, items: Focusable[]): { screen: string; initial: number; force: boolean } {
    const gd = this.hooks.gamedata()
    const hd = h('div', { class: 'header' })
    if (Array.isArray(d.doll)) hd.append(tileCanvas(gd, (d.doll as [number, number][]).map((x) => ({ t: x[0], tex: 3, ymax: x[1] })), 2))
    hd.append(h('span', { html: formattedStringToHtml(String(d.title || '')) }))
    el.append(hd)
    if (d.prompt) el.append(h('div', { class: 'header', html: formattedStringToHtml(String(d.prompt)) }))
    const descriptions: string[] = []
    // ui-layouts.js newgame_choice_init / style.css .paneset: every description is a pane in the same grid
    // cell and only the current one is visible, so the block is sized by the longest and the popup never
    // resizes as the cursor moves (Random and the recommended rows have empty ones)
    const descEl = h('div', { class: 'descriptions paneset' })
    const showDescription = (i: number) => {
      descEl.querySelectorAll('.pane').forEach((pane, j) => pane.classList.toggle('current', j === i))
    }
    const focusKey = typeof p.state.button_focus === 'number' ? (p.state.button_focus as number) : undefined
    const buttons: HTMLElement[] = []
    // the sub grid's rows follow the main grid's, so down from the last species reaches the random / recommended row
    let rowBase = 0
    const icon = newgameIconSize()
    const grid = (data: Record<string, unknown> | undefined, cls: string) => {
      const g = h('div', { class: 'grid ' + cls })
      if (!data) return g
      const menuId = String(data.menu_id || '')
      let maxCol = 1
      let maxRow = -1
      for (const b of (data.buttons as Record<string, unknown>[]) || []) {
        const btn = h('div', { class: 'button hlc-' + (b.highlight_colour ?? 0) })
        if (Array.isArray(b.tile) && (b.tile as TileRef[]).length) btn.append(tileCanvas(gd, b.tile as TileRef[], 1, icon))
        const labels = (b.labels as string[]) || [String(b.label || '')]
        for (const l of labels) btn.append(h('span', { html: formattedStringToHtml(l) }))
        markHotkeyPrefix(btn)
        const x = Number(b.x) + 1
        const y = Number(b.y) + 1
        maxCol = Math.max(maxCol, x)
        maxRow = Math.max(maxRow, Number(b.y))
        btn.style.gridRow = String(y)
        btn.style.gridColumn = String(x)
        const hk = Number(b.hotkey)
        btn.dataset.hotkey = String(hk)
        descriptions.push(String(b.description || ''))
        const descIndex = descriptions.length - 1
        if (focusKey !== undefined && hk === focusKey) btn.classList.add('selected')
        // ui-layouts.js focus_button: the highlight and the description move, and the server is told
        const show = () => {
          for (const o of buttons) o.classList.toggle('selected', o === btn)
          showDescription(descIndex)
          this.hooks.send(cm.outerMenuFocus(hk, menuId))
        }
        const item: Focusable = {
          label: labels.map((l) => formattedStringToText(l)).join(' ').trim() || String.fromCharCode(hk),
          el: btn,
          activate: () => {
            this.hooks.send(cm.outerMenuFocus(hk, menuId))
            this.hooks.send(cm.key(hk))
          },
          onFocus: show,
          row: rowBase + Number(b.y),
          col: Number(b.x),
          group: cls,
          id: cls + ':' + hk,
        }
        btn.addEventListener('mouseenter', () => {
          // the pointer moves the one cursor too, so A and Enter take what the mouse is over
          if (!this.pointerLive) return
          const i = this.focusables.indexOf(item)
          if (i >= 0 && this.nav.count === this.focusables.length) this.nav.focus(i)
          else show()
        })
        tapLights(btn, () => btn.classList.contains('selected'), () => {
          const i = this.focusables.indexOf(item)
          if (i >= 0 && this.nav.count === this.focusables.length) this.nav.focus(i)
          else show()
        })
        btn.addEventListener('click', item.activate)
        items.push(item)
        buttons.push(btn)
        g.append(btn)
      }
      for (const l of (data.labels as Record<string, unknown>[]) || []) {
        const lb = h('div', { class: 'label', html: formattedStringToHtml(String(l.label || '')) })
        lb.style.gridRow = String(Number(l.y) + 1)
        lb.style.gridColumn = String(Number(l.x) + 1)
        g.append(lb)
      }
      g.style.gridTemplateColumns = `repeat(${maxCol}, auto)`
      rowBase += maxRow + 1
      return g
    }
    const mainData = d['main-items'] as Record<string, unknown> | undefined
    const main = grid(mainData, 'main')
    const sub = grid(d['sub-items'] as Record<string, unknown>, 'sub')
    const body = h('div', { class: 'body', style: { padding: '0' } }, main)
    el.append(body, sub)
    const sel = items.findIndex((f) => f.el.classList.contains('selected'))
    for (const text of descriptions) descEl.append(h('span', { class: 'pane', html: formattedStringToHtml(text) }))
    showDescription(sel)
    el.append(descEl)
    if (sel >= 0) {
      const selEl = items[sel].el
      requestAnimationFrame(() => selEl.scrollIntoView({ block: 'nearest' }))
    }
    // one screen per grid (species, then background: same popup type, new menu_id)
    const screen = 'popup:newgame-choice:' + String(mainData?.menu_id || '')
    const serverFocus = screen + ':' + (focusKey ?? '')
    const force = !p.state.from_client && serverFocus !== this.newgameFocus
    this.newgameFocus = serverFocus
    return { screen, initial: Math.max(0, sel), force }
  }

  private renderCrt(state: GameState): HTMLElement {
    const el = h('div', { class: 'popup' })
    el.append(this.crtBody(state, 'crt', true))
    return el
  }

  /**
   * A CRT text screen, one element per line. The lines are the server's own
   * HTML (tileweb-text.cc WebTextArea::send emits <span class='fgN'>; the
   * official text.js injects it verbatim), so no formatted-string pass here.
   * On a screen the scraper knows (the skills screen), each hotkey the text
   * prints gets a cursor marker over its row, measured in `ch` since the
   * screen is monospace; the markers are the focusables. Where the popup is
   * too narrow for crawl's two columns of skills, they stand in one
   * (`crtLayout`).
   */
  private crtBody(state: GameState, tag: string, top: boolean): HTMLElement {
    const pre = h('div', { class: 'crt' })
    let lines: string[] = []
    const areas = [state.crt.lines, ...Array.from(state.crt.areas.entries()).filter(([k]) => k !== 'crt').map(([, v]) => v)]
    for (const area of areas) {
      const max = Math.max(-1, ...area.keys())
      for (let i = 0; i <= max; i++) lines.push(area.get(i) || '')
    }
    const layout = tag === 'skills' ? this.crtLayout(tag, lines) : null
    if (layout) this.crtFitted = { tag, lines, key: layout.key, el: pre }
    if (layout?.stacked) {
      lines = layout.stacked
      if (layout.font) pre.style.fontSize = layout.font + 'px'
    }
    const hotkeys = scrapeCrt(tag, lines)
    const els = lines.map((l, i) => h('div', { class: 'crt-line' + (layout?.prose?.has(i) ? ' wrap' : ''), html: l || ' ' }))
    pre.append(...els)
    if (!top) return pre
    this.crtFooter = hotkeys.filter((hk) => hk.kind === 'footer' && els[hk.line]).map((hk) => ({ sw: printedSwitch(hk.key, hk.label), root: els[hk.line], start: hk.col, end: hk.col + hk.len }))
    const items: Focusable[] = []
    // skill-menu.cc: `=` puts the screen in set-target mode (set_flag, so a second `=` is harmless)
    // and a skill's letter then prompts for its target (read_skill_target, text input `skill_target`).
    // A row's Y sends both, so one press asks for the target without a mode switch first. The screen
    // only prints the switch when targets are available (not for a Gnoll), and in set-target mode
    // it prints `[-] clear selected target` in its stead.
    const targets = tag === 'skills' && hotkeys.some((hk) => hk.kind === 'footer' && (hk.key === '=' || /skill target|selected target/.test(hk.label)))
    for (const hk of hotkeys) {
      const line = els[hk.line]
      if (!line) continue
      const marker = h('span', { class: 'crt-hot ' + hk.kind, style: { left: hk.col + 'ch', width: hk.len + 'ch' }, title: hk.label })
      const send = () => this.hooks.send(cm.input(hk.key))
      line.append(marker)
      // rows sit in the screen's columns; footer switches get columns of their own so a
      // column walk never jumps from the last row into the footer
      const n = Number(hk.group.replace(/\D/g, '')) || 0
      const col = hk.kind === 'row' ? n : 10 + n
      const item: Focusable = { label: hk.label, el: marker, activate: send, row: hk.line, col, group: hk.group, id: hk.kind + ':' + hk.key }
      if (targets && hk.kind === 'row') item.alt = { label: 'Set target', activate: () => this.hooks.send(cm.input('=' + hk.key)) }
      // a click toggles a skill at once and lights it, so its Set target is the touch bar's next press
      marker.addEventListener('click', () => {
        const at = hk.kind === 'row' && this.nav.count === this.focusables.length ? this.focusables.indexOf(item) : -1
        if (at >= 0) this.nav.focus(at)
        send()
      })
      items.push(item)
    }
    // the skills screen is two columns of rows, and a row often has an entry in
    // only one of them: left / right cross columns rather than staying on the line
    this.registerFocus('crt:' + tag, items, { wrap: true, pageRows: 8, columns: true })
    return pre
  }

  /**
   * How the skills screen stands in its popup: as crawl lays it out where
   * its widest line fits, else in one column (crt-scrape.ts `stackSkills`),
   * and always in one column on a phone held upright, where the two would
   * only fit at a size too small to read,
   * the font brought down only where even that column is too wide for the
   * popup; the prose under the rows (`prose`, line numbers) wraps instead.
   * `key` names the layout, so a resize lays the screen out again only when
   * it changes (`refitCrt`). Null where nothing is laid out to measure.
   */
  private crtLayout(tag: string, lines: string[]): { key: string; stacked?: string[]; font?: number; prose?: Set<number> } | null {
    const cls = 'popup menu menu_' + tag
    const room = this.crtRoom(cls, lines.length)
    if (!room) return null
    const width = (ls: string[]) => Math.max(0, ...ls.map((l) => crtPlainText(l).trimEnd().length))
    const upright = !!this.root.closest('.phone') && window.matchMedia('(orientation: portrait)').matches
    if (!upright && width(lines) <= room.cols) return { key: 'wide' }
    const stacked = stackSkills(lines)
    const hotkeys = scrapeCrt(tag, stacked)
    const hot = new Set(hotkeys.map((hk) => hk.line))
    const rows = Math.max(-1, ...hotkeys.filter((hk) => hk.kind === 'row').map((hk) => hk.line))
    const prose = new Set(stacked.flatMap((_, i) => (i > rows && !hot.has(i) ? [i] : [])))
    const tall = this.crtRoom(cls, stacked.length) ?? room
    const need = width(stacked.filter((_, i) => !prose.has(i)))
    const font = need > tall.cols ? Math.floor((tall.font * tall.cols * 10) / need) / 10 : undefined
    return { key: 'stacked:' + (font ?? ''), stacked, font, prose }
  }

  /**
   * The width a CRT popup of class `cls` may grow to, in columns of its font:
   * a stand-in as wide as it can be, `lines` tall so a scrollbar takes its
   * share as the real one's would, measured and taken away again.
   */
  private crtRoom(cls: string, lines: number): { cols: number; font: number } | null {
    const probe = h('span', null, 'x'.repeat(200))
    const rows = Array.from({ length: Math.max(0, lines - 1) }, () => h('div', { class: 'crt-line' }, ' '))
    const crt = h('div', { class: 'crt' }, h('div', { class: 'crt-line' }, probe), ...rows)
    const el = h('div', { class: cls, style: { visibility: 'hidden' } }, crt)
    this.root.append(el)
    const cs = getComputedStyle(crt)
    const ch = probe.getBoundingClientRect().width / 200
    const inner = crt.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const font = parseFloat(cs.fontSize)
    el.remove()
    return ch > 0 && inner > 0 ? { cols: inner / ch, font } : null
  }

  /** The overlay stack resized: where the skills screen's layout no longer fits its room, the next update builds it again. */
  private refitCrt() {
    const f = this.crtFitted
    if (!f?.el.isConnected) return
    if (this.crtLayout(f.tag, f.lines)?.key !== f.key) this.lastUiRev = -1
  }

  // ------------------------------------------------------------ focus layer

  private popupIds = new WeakMap<Popup, number>()
  private nextPopupId = 0
  /** Each popup's own number, for the cursor's screen: the state object lives as long as the popup is up. */
  private popupId(p: Popup): number {
    let id = this.popupIds.get(p)
    if (id === undefined) this.popupIds.set(p, (id = ++this.nextPopupId))
    return id
  }

  /** A renderer's focusables for the top overlay; the last registration of a build wins. */
  private registerFocus(screen: string, items: Focusable[], opts: FocusOptions, initial = 0, force = false) {
    this.focusables = items
    this.focusScreen = screen
    this.focusOpts = opts
    this.focusInitial = initial
    this.focusForce = force
    this.focusGen++
  }

  /**
   * The prompt card: a yes/no or multi-choice prompt (parsed by the context
   * from the prompt channel, or from the yes/no menu crawl asks in a browser,
   * only while the server says one is up) in the middle of the view: the
   * question and one chip per answer, nothing of the message log, which stays
   * in its pane. Each chip wears what fires it on the device that spoke last,
   * as the action bar does (hud.ts renderBar): after the pad, the button
   * (`promptButtons`), after the keyboard or the mouse the hotkey as a key cap.
   * A choice prompt that is nothing but its options (`promptLead`) prints no
   * question line: the chips are the question, headed by its verb.
   *
   * A yes/no has no cursor: A is Yes and B is No, whatever crawl's default
   * is, and the keyboard's Enter is that default, which its chip says. A
   * choice prompt is a row the cursor walks, lit on its first chip; the stat
   * gain, which cannot be taken back, starts with nothing lit, so a press
   * carried over from the --more-- before it spends nothing. Called every
   * frame; it rebuilds when the prompt or the device changes, and a change of
   * device keeps the cursor where it was (the screen is the prompt's alone).
   * `--more--` has no card at all (bindings.ts MORE).
   */
  updatePrompt(mode: Mode, prompt: ParsedPrompt | undefined, device: InputDevice = 'pad') {
    let screen = ''
    let chips: { label: string; hotkey: string; colour?: number; send: () => void; cancel?: boolean }[] = []
    let text = ''
    let lead: string | null = null
    let buttons = new Map<string, Button>()
    let letters: ParsedPrompt | null = null
    let yesno = false
    let dflt: string | undefined
    let unlit = false
    if (mode === 'yesno' || mode === 'prompt') {
      const p: ParsedPrompt | undefined = prompt ?? (mode === 'yesno' ? DEFAULT_YESNO : undefined)
      if (p && p.options.length) {
        text = p.text
        // a yes/no's text is the question, its Yes and No are not in it; a choice prompt's may be only its options
        lead = p.yesno ? null : promptLead(text)
        screen = mode + '|' + text + '|' + (p.letters ? p.letters + '|' + (p.from ?? '') + '|' : '') + p.options.map((o) => o.hotkey + '=' + o.label + (o.held ? ':' + o.held : '')).join(',')
        // Tab and Enter are keys, not text (context.ts NAMED_KEYS)
        chips = p.options.map((o) => ({ label: o.label, hotkey: o.hotkey, colour: o.colour, send: () => this.hooks.send(o.hotkey === '\t' || o.hotkey === '\r' ? cm.key(o.hotkey.charCodeAt(0)) : cm.input(o.hotkey)), cancel: o.hotkey.toLowerCase() === 'n' && p.yesno }))
        buttons = promptButtons(p)
        letters = p.letters ? p : null
        yesno = p.yesno
        dflt = p.default
        unlit = !p.cancel
      }
    }
    const key = screen && screen + '|' + device
    if (key === this.promptKey) return
    const sameScreen = !!screen && screen === this.promptScreen
    this.promptKey = key
    this.promptScreen = screen
    this.promptEl?.remove()
    this.promptEl = null
    this.promptFocusables = []
    this.promptInitial = unlit ? -1 : 0
    if (!sameScreen) this.focusGen++
    if (!key) return
    const padKind = this.hooks.padKind?.() ?? 'xbox'
    const pad = device === 'pad'
    const el = h('div', { class: 'prompt-card' + (pad ? '' : ' kbd'), 'data-client': '1' })
    if (text && lead === null) el.append(h('div', { class: 'text' }, text))
    if (letters) {
      this.letterGrid(el, letters, chips)
    } else {
      this.promptFocusOpts = { wrap: true, linear: true }
      const rowEl = h('div', { class: 'chips' })
      if (lead) rowEl.append(h('span', { class: 'lead' }, lead))
      chips.forEach((c, i) => {
        const b = buttons.get(c.hotkey)
        const keyName = c.hotkey === '\t' ? 'Tab' : c.hotkey === '\r' ? 'Enter' : c.hotkey
        // a label that already spells its key ("(S)trength") needs no cap beside it: the key would read twice
        const spelled = c.label.includes('(' + c.hotkey + ')')
        const caps: Element[] = pad ? (b ? [glyph(b, padKind)] : []) : spelled ? [] : [h('kbd', null, keyName)]
        // the keyboard's Enter is crawl's default answer: the chip it takes says so
        if (!pad && c.hotkey === dflt) caps.push(h('kbd', { class: 'default' }, 'Enter'))
        const title = pad ? (b ? glyphName(b, padKind) : c.label) : 'Press ' + keyName + (c.hotkey === dflt ? ' or Enter' : '')
        const chip = h('span', { class: 'chip' + (b ? ' ' + b : '') + (c.hotkey === dflt ? ' default' : ''), title }, ...caps, h('span', { class: 'label' }, c.label))
        chip.addEventListener('click', c.send)
        rowEl.append(chip)
        // a yes/no's answers are on A and B, not under a cursor
        if (yesno) return
        // one row of chips; the card is linear, so up/down walk it as well as left/right
        const item: Focusable = { label: c.label, el: chip, activate: c.send, row: 0, col: i, id: 'chip:' + i }
        // the bar names the focused answer on A in the log's own colour (bindings.ts actionLabel)
        if (c.colour !== undefined) item.colour = c.colour
        this.promptFocusables.push(item)
      })
      el.append(rowEl)
    }
    this.root.append(el)
    this.promptEl = el
    // the same prompt drawn for another device: the cursor stays on the chip it was on
    if (sameScreen) this.nav.set(this.promptFocusables, 'prompt:' + screen, this.promptFocusOpts, this.promptInitial)
  }

  /**
   * The letter picker on a prompt card (context.ts `ParsedPrompt.letters`):
   * a chip per inventory letter in four rows of thirteen, a-m, n-z, A-M,
   * N-Z, so a letter is at most six presses from any other, with the
   * bumpers hopping two rows between the cases. The d-pad walks the grid and
   * A sends the lit letter, as a choice prompt's chips work; the cursor
   * starts on the letter being moved (`from`), marked as such, and letters
   * that hold something are marked too. Over the inventory a line under the
   * grid names what the lit letter holds, following the cursor, so the
   * player sees what a swap would displace before pressing. A physical
   * keyboard types the letter as it always did.
   */
  private letterGrid(el: HTMLElement, p: ParsedPrompt, chips: { label: string; hotkey: string; send: () => void }[]) {
    const COLS = 13
    const grid = h('div', { class: 'letters' })
    const slot = h('div', { class: 'slot' })
    const opts = p.options
    const describe = (i: number) => {
      if (p.letters !== 'item') return
      const o = opts[i]
      clear(slot)
      slot.append(h('b', null, o.hotkey), o.held ? h('span', { html: formattedStringToHtml(o.held) }) : h('span', { class: 'empty' }, 'empty'))
    }
    chips.forEach((c, i) => {
      const o = opts[i]
      const chip = h('div', { class: 'chip letter' + (o.held ? ' held' : '') + (o.hotkey === p.from ? ' from' : ''), title: o.held ? formattedStringToText(o.held) : 'empty' }, c.label)
      chip.addEventListener('click', c.send)
      grid.append(chip)
      this.promptFocusables.push({ label: c.label, el: chip, activate: c.send, row: Math.floor(i / COLS), col: i % COLS, id: 'letter:' + c.hotkey, onFocus: () => describe(i) })
    })
    el.append(grid)
    if (p.letters === 'item') el.append(slot)
    const from = p.from ? opts.findIndex((o) => o.hotkey === p.from) : -1
    this.promptInitial = from >= 0 ? from : 0
    this.promptFocusOpts = { wrap: true, pageRows: 2 }
    describe(this.promptInitial)
  }

  /** Which focus set the mode reads: the card for prompts, the top overlay otherwise. */
  private focusSet(ctx: Context): { items: Focusable[]; screen: string; opts: FocusOptions; initial: number; force: boolean } {
    if (ctx.mode === 'yesno' || ctx.mode === 'prompt') {
      return { items: this.promptFocusables, screen: 'prompt:' + this.promptScreen, opts: this.promptFocusOpts, initial: this.promptInitial, force: false }
    }
    return { items: this.focusables, screen: this.focusScreen, opts: this.focusOpts, initial: this.focusInitial, force: this.focusForce }
  }

  /** Seat the cursor on the current focus set after a rebuild. Called every frame; cheap when nothing changed. */
  syncFocus(ctx: Context) {
    if (!isFocusMode(ctx)) {
      if (this.nav.count) this.nav.clear()
      this.focusSynced = this.focusGen
      return
    }
    if (this.focusSynced === this.focusGen) return
    this.focusSynced = this.focusGen
    const set = this.focusSet(ctx)
    this.nav.set(set.items, set.screen, set.opts, set.initial, set.force)
  }

  /** The cursor as the bindings see it, when the mode has one. */
  focusInfo(ctx: Context): FocusInfo | undefined {
    if (!isFocusMode(ctx)) return undefined
    return this.nav.info()
  }

  /**
   * A focus operation, from the pad or from a key that stands for a pad
   * button (bindings.ts `screenKey`): one path for both. With nothing lit the
   * op falls back to the key the official client would send: Esc to close a
   * popup or cancel, Enter to confirm, the arrow to scroll or move.
   */
  focusOp(state: GameState, ctx: Context, op: FocusOp) {
    this.pointerLive = false
    if (ctx.mode === 'menu' && ctx.menu?.menu.type !== 'crt') return this.menuOp(state, op)
    // text to read with nothing lit: up, down and the bumpers read it; left and right light the row of keys under it
    const reading = ctx.mode === 'popup' && this.popupScrolls && !this.nav.current() && (op === 'next' || op === 'prev' || op === 'pageNext' || op === 'pagePrev')
    // on a popup the cursor takes up and down only where it can move; at an edge they scroll the text
    if (reading || !this.focusKeyMove(op)) this.focusFallbackKey(ctx, op)
  }

  private focusKeyMove(op: FocusOp): boolean {
    switch (op) {
      case 'select':
        return this.nav.activate()
      case 'altSelect':
        return this.nav.altActivate()
      case 'cancel':
        return this.nav.cancel()
      case 'prev':
        return this.nav.move('up')
      case 'next':
        return this.nav.move('down')
      case 'left':
        return this.nav.move('left')
      case 'right':
        return this.nav.move('right')
      case 'pageNext':
        return this.nav.page(1)
      case 'pagePrev':
        return this.nav.page(-1)
      case 'first':
        return this.nav.first()
      case 'last':
        return this.nav.last()
    }
  }

  private focusFallbackKey(ctx: Context, op: FocusOp) {
    // a yes/no has no cursor: its answers are A and B (bindings.ts promptTable), and nothing moves
    if (ctx.mode === 'yesno') return
    // a popup that scrolls on the client (describe screens, help, the game-over
    // text) takes the moves itself, as the arrows and PgUp / PgDn do on a keyboard
    if (ctx.mode === 'popup' || ctx.mode === 'ended') {
      const scroll: Partial<Record<FocusOp, ScrollKey>> = { prev: 'lineUp', next: 'lineDown', pagePrev: 'pageUp', pageNext: 'pageDown', first: 'home', last: 'end' }
      const k = scroll[op]
      if (k && this.popupTop && SCROLLER_POPUPS.has(this.popupTop.type) && this.popupScroll(k)) return
    }
    const fb = focusFallback(ctx)
    const keys: Record<FocusOp, number | null> = {
      select: fb.select === 'close' ? Keys.ESC : Keys.ENTER,
      // a second action is the item's own: nothing to fall back to
      altSelect: null,
      cancel: Keys.ESC,
      prev: Keys.CK_UP,
      next: Keys.CK_DOWN,
      left: Keys.CK_LEFT,
      right: Keys.CK_RIGHT,
      pageNext: Keys.CK_PGDN,
      pagePrev: Keys.CK_PGUP,
      first: Keys.CK_HOME,
      last: Keys.CK_END,
    }
    const k = keys[op]
    if (k !== null) this.hooks.send(cm.key(k))
  }

  // --------------------------------------------------------- popup scroller

  /**
   * The element a popup scrolls: its `.body` (ui-layouts.js wraps each
   * layout's body in a scroller; the feature and card popups scroll the whole
   * popup, which here is the tallest body). The spell list of a describe
   * popup is a body of its own and does not count.
   */
  private scrollBodyOf(el: HTMLElement): HTMLElement | null {
    const bodies = (Array.from(el.children) as HTMLElement[]).filter((c) => c.classList.contains('body') && !c.classList.contains('spellset'))
    if (!bodies.length) return null
    let best = bodies[0]
    for (const b of bodies) if (b.scrollHeight - b.clientHeight > best.scrollHeight - best.clientHeight) best = b
    return best
  }

  private popupScrollBody(): HTMLElement | null {
    return this.popupEl ? this.scrollBodyOf(this.popupEl) : null
  }

  /** ui-layouts.js scroller_line_height: the height of one line of the body's text. */
  private lineHeightOf(body: HTMLElement): number {
    const cs = getComputedStyle(body)
    const lh = parseFloat(cs.lineHeight)
    if (lh > 0) return lh
    const fs = parseFloat(cs.fontSize)
    return fs > 0 ? fs * 1.2 : 16
  }

  /** ui-layouts.js scroller_scroll_to_line: the server's line, or the end for FS_START_AT_END. */
  private scrollToLine(body: HTMLElement, line: number) {
    if (line === 2147483647) body.scrollTop = body.scrollHeight - body.clientHeight
    else body.scrollTop = line * this.lineHeightOf(body)
  }

  /**
   * ui-layouts.js scroller_handle_key: a line, a page or an end. False when
   * the top popup has no scrolling body. A page is the body's height in
   * whole lines less one, so the last line read stays in view; the official
   * client gets the same overlap from the 24 px of its fade shades.
   */
  private popupScroll(key: ScrollKey): boolean {
    const body = this.popupScrollBody()
    if (!body) return false
    const lh = this.lineHeightOf(body)
    const page = Math.max(1, Math.floor(body.clientHeight / lh) - 1) * lh
    switch (key) {
      case 'lineUp':
        body.scrollTop -= lh
        break
      case 'lineDown':
        body.scrollTop += lh
        break
      case 'pageUp':
        body.scrollTop -= page
        break
      case 'pageDown':
        body.scrollTop += page
        break
      case 'home':
        this.scrollToLine(body, 0)
        break
      case 'end':
        this.scrollToLine(body, 2147483647)
        break
    }
    // a key reports at once (ui-layouts.js update_server_scroll), the wheel after a pause
    this.reportScrollerScroll()
    return true
  }

  /** Stop the timers still pending: a screen that is gone reports no scroll and scrolls nothing. */
  destroy() {
    if (this.scrollTimer) clearTimeout(this.scrollTimer)
    this.scrollTimer = null
    if (this.scrollerTimer) clearTimeout(this.scrollerTimer)
    this.scrollerTimer = null
  }

  /** ui-layouts.js update_server_scroll: a formatted scroller's top line, so the server keeps our place. */
  private reportScrollerScroll() {
    if (this.scrollerTimer) {
      clearTimeout(this.scrollerTimer)
      this.scrollerTimer = null
    }
    if (!this.popupTop || this.popupTop.type !== 'formatted-scroller' || this.hooks.watching()) return
    const body = this.popupScrollBody()
    if (!body) return
    this.hooks.send(cm.formattedScrollerScroll(Math.round(body.scrollTop / this.lineHeightOf(body))))
  }

  /**
   * A keyboard key while a popup is up: ui-layouts.js scroller_handle_key,
   * which the official client runs before anything reaches the server.
   * Returns true when the key scrolled the popup (consumed); false leaves it
   * raw, exactly as there.
   */
  popupKey(state: GameState, ev: NavKeyLike): boolean {
    const p = topPopup(state)
    if (!p || p !== this.popupTop) return false
    const intent = scrollKeyIntent(p.type, ev)
    if (!intent) return false
    return this.popupScroll(intent)
  }

  // ------------------------------------------------------------- text input

  private renderTextInput(state: GameState): HTMLElement {
    const ti = state.textInput!
    const number = numberPrompt(ti.tag)
    const inLog = typedInLog(ti)
    const el = h('div', { class: 'popup text-input' + (number ? ' number' : '') + (inLog ? ' in-log' : '') + (ti.tag ? ' tag-' + ti.tag : '') })
    const input = h('input', { class: 'text', type: 'text', maxlength: ti.maxlen, size: ti.size })
    if (inLog) {
      // the pane draws what is typed after crawl's prompt (hud.ts renderMessages): the typing goes into an unseen
      // field over the pane, which a tap or a click on the log focuses again (a phone keyboard put away, say)
      this.logInput = el
      input.autocapitalize = 'off'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.addEventListener('input', () => {
        ti.text = input.value
        this.hooks.typed?.()
      })
    }
    // skill-menu.cc read_skill_target asks "Enter a skill target for Fighting: ": the skill stands out, the colon goes
    const skill = ti.tag === 'skill_target' ? /^Enter a skill target for (.+?):?\s*$/.exec(ti.prompt || '') : null
    const header = skill
      ? h('div', { class: 'header' }, h('span', { class: 'what' }, 'Skill target'), h('span', { class: 'skill' }, skill[1]))
      : h('div', { class: 'header', html: formattedStringToHtml(ti.prompt || 'Input here (ESC to cancel): ') })
    el.append(header, h('div', { class: 'body' }, input))
    // the keys, for a keyboard: the pad's keyboard brings its own line, and stands this one down (styles.css)
    if (skill) el.append(h('div', { class: 'keys-hint' }, h('span', null, h('b', null, 'Enter'), ' set'), h('span', null, h('b', null, '-'), ' clear'), h('span', null, h('b', null, 'Esc'), ' cancel')))
    this.wireInput(input, ti, true)
    return el
  }

  /**
   * Wire a field to a server text prompt, following the official textinput.js:
   * Enter submits with a CR, Esc sends ESC, up/down recall history, and the
   * prompt's tag decides which characters are hotkeys rather than text.
   */
  private wireInput(input: HTMLInputElement, ti: { tag?: string; type?: string; text?: string; historyId?: string; select_prefill?: boolean; select?: boolean }, focus: boolean) {
    const tag = ti.tag
    const seed = ti.type === 'seed-selection'
    input.disabled = false
    input.value = ti.text || ''
    let history: string[] | undefined
    let historyPos = 0
    if (ti.historyId) {
      history = histories[ti.historyId] || (histories[ti.historyId] = [])
      historyPos = history.length
    }
    const send = (finalChar: number) => {
      if (history && input.value.length > 0) {
        const at = history.indexOf(input.value)
        if (at !== -1) history.splice(at, 1)
        history.push(input.value)
        if (history.length > HISTORY_SIZE) history.shift()
      }
      this.submitText(input.value, tag, finalChar)
    }
    const special = (ch: string): boolean => {
      if (tag === 'stash_search') {
        if (ch === '?' && input.value.length === 0) {
          this.hooks.send(cm.key(63))
          return true
        }
      } else if (tag === 'repeat') {
        if (!/^\d$/.test(ch)) {
          send(ch.charCodeAt(0))
          return true
        }
      } else if (tag === 'travel_depth') {
        if ('<>?$^-p'.includes(ch)) {
          send(ch.charCodeAt(0))
          return true
        }
      } else if (tag === 'skill_target') {
        if (ch === '-') {
          send(ch.charCodeAt(0))
          return true
        }
      } else if (seed) {
        // '-' clears, '?' helps, 'd' picks the daily seed; anything but a digit is refused (keyfunc on the crawl side)
        if (ch === '-' || ch === '?' || ch === 'd') {
          this.hooks.send(cm.key(ch.charCodeAt(0)))
          return true
        }
        if (!/^\d$/.test(ch)) return true
      }
      return false
    }
    const target: OskTarget = {
      input,
      submit: () => send(13),
      cancel: () => this.hooks.send(cm.key(27)),
      special,
    }
    // travel.cc _travel_depth_keyfilter: the keys that move the default target, as a row of the pad's keyboard
    if (tag === 'travel_depth') target.extras = TRAVEL_DEPTH_KEYS
    // the prompt opened off Y (Set target on a skill row), so Y does not also confirm it: Start does (bindings.ts SKILL_TARGET_TEXT)
    if (submitOnStartOnly(tag)) target.submitButton = 'START'
    // a number is typed on the number pad: a tap on the field brings up no phone keyboard over it
    target.numpad = seed ? undefined : numberPrompt(tag)
    input.inputMode = target.numpad ? 'none' : ''
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation()
      if (ev.key === 'Escape') {
        ev.preventDefault()
        target.cancel()
      } else if (ev.key === 'Enter') {
        ev.preventDefault()
        target.submit()
      } else if (history && history.length > 0 && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
        historyPos += ev.key === 'ArrowUp' ? -1 : 1
        if (historyPos < 0) historyPos = history.length - 1
        if (historyPos >= history.length) historyPos = 0
        input.value = history[historyPos]
        input.setSelectionRange(input.value.length, input.value.length)
        ev.preventDefault()
      } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && special(ev.key)) ev.preventDefault()
    })
    this.textTarget = target
    if (focus) {
      setTimeout(() => {
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
        // init_input's select_prefill and update_input's select both mean "select all"
        if (ti.select_prefill || ti.select) input.select()
      }, 20)
    }
  }

  /**
   * Stand a line read in the message pane over the pane (`pane`, in the
   * page's pixels; null while the pane is hidden): the popup is unseen
   * there (styles.css .in-log), a tap or a click on the log reaching its field.
   * The pane is measured only while there is such a line: a measure forces
   * the frame's layout, and this runs every frame.
   */
  placeLogInput(measure: () => DOMRect | null) {
    const el = this.logInput
    if (!el) return
    const pane = measure()
    el.classList.toggle('placed', !!pane)
    if (!pane) return
    const at = this.root.getBoundingClientRect()
    el.style.setProperty('--log-left', pane.left - at.left + 'px')
    el.style.setProperty('--log-top', pane.top - at.top + 'px')
    el.style.setProperty('--log-w', pane.width + 'px')
    el.style.setProperty('--log-h', pane.height + 'px')
  }

  private submitText(text: string, tag?: string, finalChar = 13) {
    // ctrl-u + ctrl-k wipe any prefill on the crawl side; 'repeat' has none
    if (tag !== 'repeat') {
      this.hooks.send(cm.key(21))
      this.hooks.send(cm.key(11))
    }
    this.hooks.send(cm.textInput(text + String.fromCharCode(finalChar)))
  }

  /**
   * Pad operations on the on-screen keyboard. The keyboard types into the
   * active server field, or into a client overlay's own field (palette
   * filter) when one has it open.
   */
  oskOp(op: string, dir?: Dir8) {
    if (!this.osk.visible) {
      const t = this.textTarget
      if (!t) return
      this.osk.attach(t, this.oskHost(t))
      // the press that reveals the keyboard leaves its cursor on the first key
      // and types nothing: it is a reveal, not a step, a letter or a shift
      if (op === 'move' || op === 'type' || op === 'shift') return
    }
    this.osk.op(op as OskOp, dir)
    if (op === 'submit' || op === 'cancel') this.osk.detach()
  }

  // ---------------------------------------------------------- client overlays

  closeClientOverlay() {
    if (!this.clientOverlay) return
    // the pause menu is a place, not a step: it opens again on the row it was left on
    const remember = this.clientOverlay.el.dataset.remember
    if (this.clientOverlay.kind === 'system' && !remember) this.systemAt = rowLabel(this.clientOverlay.items[this.clientOverlay.focus])
    else if (remember) this.choiceAt.set(remember, this.clientOverlay.focus)
    if (this.osk.input && this.clientOverlay.el.contains(this.osk.input)) this.osk.detach()
    this.clientOverlay.el.remove()
    this.clientOverlay = null
    this.hooks.onClientOverlayChange()
  }

  private openClientOverlay(kind: ClientOverlayKind, el: HTMLElement, items: HTMLElement[], back?: () => void) {
    this.closeClientOverlay()
    el.dataset.client = '1'
    this.root.append(el)
    this.clientOverlay = { kind, el, focus: 0, items, back }
    this.itemsTakeMouse(items)
    // a finger lights a row of the command lists first, since a row can spend a turn; Orbrun's
    // menus (system, settings, the shortcuts sheet) take a tap at once, as the front end's do
    if (kind === 'choices' || kind === 'palette') {
      items.forEach((it, i) => tapLights(it, () => this.clientOverlay?.items === items && this.clientOverlay.focus === i, () => this.setClientFocus(i, false)))
    }
    this.setClientFocus(0)
    this.hooks.onClientOverlayChange()
  }

  /**
   * The pointer moves the one cursor: the row the mouse is over becomes the
   * focused row, so left and right (and Enter after) act on what is under
   * the mouse and not on where the keyboard was left. The server's own menus
   * do the same with the hover their buttons send (ui-layouts.js).
   *
   * Only while the pointer is awake (`pointerLive`): once a key or a pad
   * button has the cursor, the mouse must be moved to take it back.
   */
  private itemsTakeMouse(items: HTMLElement[]) {
    items.forEach((it, i) =>
      it.addEventListener('mouseenter', () => {
        if (this.pointerLive && this.clientOverlay?.items === items) this.setClientFocus(i, false)
      }),
    )
  }

  /**
   * The line under a client menu's list: what the row the cursor is on does,
   * the way the front end's message line reads the row under `@` (menu.ts
   * `say`). One line for the menu rather than a subline on every row -- the
   * list stays a list, and only the row being considered explains itself.
   * Every row's line is stacked behind it, hidden, so the block stands as tall
   * as the longest and the dialog does not resize as the cursor moves. No
   * block at all when no row has anything to say.
   */
  private clientHint(rows: HTMLElement[]): HTMLElement | null {
    const hints = rows.map((r) => r.dataset.hint || '').filter(Boolean)
    if (!hints.length) return null
    return h('div', { class: 'menu-hint' },
      h('div', { class: 'line', 'aria-live': 'polite' }),
      h('div', { class: 'reserve', 'aria-hidden': 'true' }, ...hints.map((t) => h('span', null, t))))
  }

  private setClientFocus(i: number, scroll = true) {
    const o = this.clientOverlay
    if (!o || !o.items.length) return
    o.items[o.focus]?.classList.remove('focused')
    o.focus = ((i % o.items.length) + o.items.length) % o.items.length
    o.items[o.focus].classList.add('focused')
    const line = o.el.querySelector('.menu-hint > .line')
    if (line) line.textContent = o.items[o.focus].dataset.hint || ''
    // the mouse asks for no scrolling: a half-shown row scrolled under a resting pointer would hover the next row
    if (scroll) o.items[o.focus].scrollIntoView({ block: 'nearest' })
  }

  /** The keyboard is typing into this overlay's filter field. */
  private get clientOskOpen(): boolean {
    const o = this.clientOverlay
    return !!o && !!o.filter && this.osk.visible && this.osk.input === o.filter
  }

  /**
   * Navigation inside a client overlay. Returns true if consumed. While the
   * palette's keyboard is open, direction and select/cancel drive the
   * keyboard instead (move, type, backspace) until 'submit' closes it.
   */
  clientOverlayInput(op: ClientOverlayOp): boolean {
    const o = this.clientOverlay
    if (!o) return false
    this.pointerLive = false
    // Select is a toggle: the screen it opened goes away whole, not one step back
    // (`cancel`'s `back` would land on the screen this one was reached from). A
    // filter keyboard is the one thing it puts away first.
    if (op === 'close') {
      if (this.clientOskOpen) this.osk.detach()
      else this.closeClientOverlay()
      return true
    }
    if (this.clientOskOpen) {
      switch (op) {
        case 'next':
          this.osk.op('move', 4)
          return true
        case 'prev':
          this.osk.op('move', 0)
          return true
        case 'left':
          this.osk.op('move', 6)
          return true
        case 'right':
          this.osk.op('move', 2)
          return true
        case 'select':
          this.osk.op('type')
          return true
        case 'backspace':
          this.osk.op('backspace')
          return true
        case 'cancel':
          // backspace; on an empty field, put the keyboard away
          if (o.filter && o.filter.value.length) this.osk.op('backspace')
          else this.osk.detach()
          return true
        case 'space':
          this.osk.op('space')
          return true
        case 'submit':
        case 'keyboard':
          this.osk.detach()
          return true
        default:
          break
      }
    }
    // an empty tab of X's actions: the bumpers and the arrows turn, and there is nothing to move or pick
    if (o.kind === 'actions' && op !== 'cancel') {
      const step = ['bumperNext', 'pageNext', 'right', 'catNext'].includes(op) ? 1 : ['bumperPrev', 'pagePrev', 'left', 'catPrev'].includes(op) ? -1 : 0
      if (step) this.hooks.actionTab?.(actionNeighbour(this.actionShown, step))
      return true
    }
    switch (op) {
      case 'next':
        this.setClientFocus(o.focus + 1)
        break
      case 'prev':
        this.setClientFocus(o.focus - 1)
        break
      case 'bumperNext':
        return this.clientOverlayInput(o.category !== undefined ? 'catNext' : 'pageNext')
      case 'bumperPrev':
        return this.clientOverlayInput(o.category !== undefined ? 'catPrev' : 'pagePrev')
      case 'pageNext':
        this.setClientFocus(Math.min(o.items.length - 1, o.focus + 10))
        break
      case 'pagePrev':
        this.setClientFocus(Math.max(0, o.focus - 10))
        break
      case 'left':
      case 'right':
        if (o.category !== undefined) return this.clientOverlayInput(op === 'left' ? 'catPrev' : 'catNext')
        o.items[o.focus]?.dispatchEvent(new CustomEvent('adjust', { detail: op === 'left' ? -1 : 1 }))
        break
      case 'catNext':
      case 'catPrev':
        if (o.category !== undefined && o.rebuild && o.categories?.length) {
          o.category = (o.category + (op === 'catNext' ? 1 : -1) + o.categories.length) % o.categories.length
          o.rebuild()
        }
        break
      case 'keyboard':
        if (o.filter) {
          this.osk.attach({ input: o.filter, submit: () => this.osk.detach(), cancel: () => this.osk.detach() }, o.el)
        }
        break
      case 'first':
        this.setClientFocus(0)
        break
      case 'last':
        this.setClientFocus(o.items.length - 1)
        break
      case 'select':
      case 'submit':
      // space fires the row the cursor is on, as it does in a server menu
      case 'space':
        o.items[o.focus]?.click()
        break
      case 'backspace':
        break
      case 'cancel': {
        const back = o.back
        this.closeClientOverlay()
        back?.()
        break
      }
    }
    return true
  }

  private choiceAt = new Map<string, number>()
  /** the Start menu tab that was open last: Start comes back to it, on the row it was left on */
  private systemTab = 'character'

  /**
   * Small controller menus. Opening, highlighting and backing out never send a
   * game key. `remember` names the cursor memory (the title by default), so
   * screens that share a title can still each keep their own row.
   */
  private choiceRows(choices: { label: string; key?: string; sub?: string; tile?: string; sep?: boolean; run(): void }[]): HTMLElement[] {
    const gd = this.hooks.gamedata()
    const ids = choices.map((c) => commandTileId(gd, c.tile))
    // the icon column belongs to the list, not to the row: one icon anywhere gives every row the
    // column, blank where a command has no tile of its own, so the labels stay in one line. A list
    // that resolves none of its names (gamedata still loading, an older crawl) keeps no column at all.
    const icons = ids.some((id) => id !== undefined)
    return choices.map((choice, i) => {
      // the subline is the row's, but it is not drawn on the row: the line under the list says it
      // for whichever row the cursor is on (`clientHint`), so the list stays a list
      const row = h('li', { class: 'row level2 selectable fg7' + (icons ? ' has-tile' : '') + (choice.sep ? ' sep' : ''), role: 'button', tabindex: -1, dataset: { hotkey: choice.key && !choice.key.includes(' ') ? choice.key : '', hint: choice.sub ?? '' } },
        icons ? (ids[i] === undefined ? h('span', { class: 'tile blank', 'aria-hidden': 'true' }) : tileCanvas(gd, [{ t: ids[i]! }])) : null,
        h('span', { class: 'label' }, choice.label),
        choice.key ? h('span', { class: 'hotkey' }, choice.key) : null)
      row.addEventListener('click', () => {
        // a touch does not hover first: the clicked row is the one remembered
        const o = this.clientOverlay
        if (o) {
          const i = o.items.indexOf(row)
          if (i >= 0) this.setClientFocus(i, false)
        }
        this.closeClientOverlay()
        choice.run()
      })
      return row
    })
  }

  /**
   * The footer of a client menu (the Commands screen, a list of choices):
   * what moves the cursor and fires the row, for the keyboard. The pad's
   * stand under the panel instead, as they do under crawl's menus
   * (padPrompts), so the footer is shown only while the keyboard spoke last
   * (the stack's `device-*` class, `setDevice`). `tabs`: the menu has
   * categories on the left and right arrows.
   */
  private clientFooter(tabs: boolean): HTMLElement {
    const kbd = h('div', { class: 'more kbd-only' })
    if (tabs) kbd.append(h('kbd', null, '←'), ' ', h('kbd', null, '→'), ' Tabs · ')
    kbd.append(h('kbd', null, 'Enter'), ' Select · ', h('kbd', null, 'Esc'), ' Back')
    return kbd
  }

  /**
   * The pad's prompts under the client overlay that is up (hud.ts placeBar),
   * as crawl's menus get theirs from the situation (bindings.ts
   * promptLabels): a list has the lit row to fire, an empty tab of X's
   * actions nothing. Null with none up.
   */
  get padPrompts(): BindingLabel[] | null {
    const o = this.clientOverlay
    if (!o) return null
    if (o.kind === 'actions') return []
    return o.items.length ? [{ button: 'A', label: 'select', action: { kind: 'focus', op: 'select' }, contextual: true }] : []
  }

  /**
   * Which device spoke last (game.ts `inputFrom`): the overlays that print
   * both a pad and a keyboard reading of their controls show the one that
   * fits (styles.css `.device-pad .kbd-only`, `.kbd-only`). Called every frame; cheap when unchanged.
   */
  setDevice(device: InputDevice) {
    const cls = device === 'pad' ? 'device-pad' : 'device-keyboard'
    const was = this.device
    this.device = device
    if (this.root.classList.contains(cls) && was === device) return
    this.root.classList.remove('device-pad', 'device-keyboard')
    this.root.classList.add(cls)
    // a finger reads the touch bar, not the keyboard's hint line (styles.css .device-touch)
    this.root.classList.toggle('device-touch', device === 'touch')
    // a server text prompt that is up: the pad taking over brings the on-screen keyboard with it, and a
    // physical key or the mouse puts it away so the field it was covering shows what is typed
    const t = this.textTarget
    if (!t || this.clientOverlay) return
    const wanted = this.oskFor(t, device)
    if (wanted && !this.osk.visible) this.osk.attach(t, this.oskHost(t))
    else if (!wanted && this.osk.visible && this.osk.input === t.input) this.osk.detach()
  }

  /** Where the pad's keyboard stands: in its field's popup, or over the view when that popup is the log's unseen one. */
  private oskHost(t: OskTarget): Element {
    const popup = t.input.closest('.popup')
    return popup && popup !== this.logInput ? popup : this.root
  }

  /**
   * Whether a server text prompt comes with the on-screen keyboard up for the
   * device that spoke last: the pad's, always; a finger's, where it is a
   * number pad, there being no phone keyboard for a number (`wireInput`).
   */
  private oskFor(t: OskTarget, device: InputDevice): boolean {
    return device === 'pad' || (device === 'touch' && !!t.numpad)
  }

  showChoices(title: string, choices: { label: string; key?: string; sub?: string; tile?: string; sep?: boolean; run(): void }[], back?: () => void, remember = title) {
    const el = h('div', { class: 'popup menu game command-menu', dataset: { remember } })
    const items = this.choiceRows(choices)
    el.append(h('div', { class: 'title' }, title), h('div', { class: 'body' }, h('ol', null, ...items)))
    const hint = this.clientHint(items)
    if (hint) el.append(hint)
    el.append(this.clientFooter(false))
    this.openClientOverlay('choices', el, items, back)
    this.setClientFocus(this.choiceAt.get(remember) ?? 0)
  }

  private commandChoices(entries: CommandEntry[], run: (action: Action) => void) {
    return entries.map((c) => ({ label: c.label, key: c.key, sub: c.sub, tile: c.tile, run: () => run(c.action) }))
  }

  /**
   * Tabs over the client overlay that is open, drawn as the pack's pages are
   * (packTabs) in place of its title: the panels share one grid cell,
   * so the largest sizes the dialog while only the current one is visible and
   * takes hotkeys. The bumpers and left / right change tabs, and a change
   * never closes the overlay or restarts its opening animation (or the
   * world's dimming). Each tab keeps its own cursor, under `remember` + its
   * id, and `onTab` is told which one the player left on.
   */
  private installTabs(panels: { id: string; label: string; hint: string; tile?: string; items: HTMLElement[]; panel: HTMLElement }[], remember: string, start: string, onTab: (id: string) => void) {
    const o = this.clientOverlay!
    o.el.classList.add('tabbed')
    const gd = this.hooks.gamedata()
    const tabs = h('div', { class: 'pack-tabs command-tabs', role: 'tablist', 'aria-label': 'Sections' })
    const built = panels.map((p, index) => {
      const tabId = 'command-tab-' + p.id
      p.panel.id = 'command-panel-' + p.id
      p.panel.setAttribute('role', 'tabpanel')
      p.panel.setAttribute('aria-labelledby', tabId)
      const id = commandTileId(gd, p.tile)
      const tab = h('button', { id: tabId, type: 'button', role: 'tab', 'aria-controls': p.panel.id, 'aria-label': p.label, title: p.hint, onclick: () => { o.category = index; o.rebuild!() } }, id === undefined ? null : tileCanvas(gd, [{ t: id }]), tabName(p.label))
      this.itemsTakeMouse(p.items)
      tabs.append(tab)
      return { ...p, tab }
    })
    const refit = fitTabs(tabs)
    o.category = Math.max(0, panels.findIndex((p) => p.id === start))
    o.categories = panels.map((p) => p.id)
    o.rebuild = () => {
      if (o.items.length && o.el.dataset.remember) this.choiceAt.set(o.el.dataset.remember, o.focus)
      o.items[o.focus]?.classList.remove('focused')
      built.forEach(({ panel, tab }, i) => {
        const active = i === o.category
        panel.inert = !active
        panel.classList.toggle('inactive', !active)
        tab.classList.toggle('current', active)
        tab.setAttribute('aria-selected', String(active))
      })
      refit()
      const current = built[o.category!]
      onTab(current.id)
      o.el.dataset.remember = remember + current.id
      o.items = current.items
      o.focus = 0
      const body = o.el.querySelector('.body')
      if (body) body.scrollTop = 0
      this.setClientFocus(this.choiceAt.get(o.el.dataset.remember) ?? 0)
    }
    // the tabs stand in for the title, as the pack's and X's actions' do (packTabs, actionStrip)
    o.el.querySelector('.title')!.replaceWith(tabs)
    o.el.querySelector('.more')!.replaceWith(this.clientFooter(true))
    o.rebuild()
  }

  /**
   * The command palette: the cmd-keys.h section for the current mode
   * (command, level map, targeting, menu), filtered by typed text and by
   * category. The bindings open it with the mode's section; bumpers cycle
   * categories. Selecting a command sends exactly the key the official client
   * would.
   */
  showPalette(mode: string = 'command', startCategory?: string, back?: () => void) {
    const section = CATALOGUE.filter((c) => c.mode === mode && (mode !== 'command' || !c.key || !GAMEPAD_COMMAND_KEYS.has(c.key)))
    const categories = categoriesFor(mode)
    const el = h('div', { class: 'popup palette ours' })
    const input = h('input', { type: 'text', placeholder: 'Filter commands…' })
    const cats = h('div', { class: 'cats' })
    const list = h('div', { class: 'list' })
    const title = { command: 'Commands', levelmap: 'Level map commands', targeting: 'Targeting commands', menu: 'Menu commands' }[mode] || 'Commands'
    el.append(h('div', { class: 'header' }, title), cats, h('div', { style: { padding: '0.3rem 0.8rem' } }, input), list)
    let catIndex = Math.max(0, categories.indexOf(startCategory || 'all'))
    const build = () => {
      const filter = input.value.toLowerCase()
      const cat = categories[catIndex]
      clear(cats)
      categories.forEach((c, i) => {
        const chip = h('span', { class: 'chip' + (i === catIndex ? ' current' : '') }, c)
        chip.addEventListener('click', () => {
          catIndex = i
          if (this.clientOverlay) this.clientOverlay.category = i
          build()
        })
        cats.append(chip)
      })
      clear(list)
      const items: HTMLElement[] = []
      for (const c of section) {
        if (cat !== 'all' && c.category !== cat) continue
        if (filter && !(c.label + ' ' + c.category + ' ' + c.id).toLowerCase().includes(filter)) continue
        const it = h('div', { class: 'item' }, h('span', null, c.label), h('span', { class: 'cat' }, `${c.category} · ${keyName(c)}`))
        it.addEventListener('click', () => {
          this.closeClientOverlay()
          const msg = commandMessage(c)
          if (msg) this.hooks.send(msg)
        })
        list.append(it)
        items.push(it)
      }
      if (this.clientOverlay) {
        this.clientOverlay.items = items
        this.clientOverlay.focus = 0
        this.itemsTakeMouse(items)
        this.setClientFocus(0)
      }
      return items
    }
    const items = build()
    input.addEventListener('input', () => build())
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation()
      if (ev.key === 'Escape') this.clientOverlayInput('cancel')
      else if (ev.key === 'Enter') this.clientOverlayInput('select')
      else if (ev.key === 'ArrowDown') this.clientOverlayInput('next')
      else if (ev.key === 'ArrowUp') this.clientOverlayInput('prev')
      else if (ev.key === 'Tab') this.clientOverlayInput(ev.shiftKey ? 'catPrev' : 'catNext')
      else return
      ev.preventDefault()
    })
    this.openClientOverlay('palette', el, items, back)
    const o = this.clientOverlay!
    o.filter = input
    o.category = catIndex
    o.categories = categories
    o.rebuild = () => {
      catIndex = o.category ?? 0
      build()
    }
    setTimeout(() => input.focus(), 20)
  }

  /**
   * The Start menu, drawn as the game draws a menu: a letter per item, the
   * hovered line lit. It is a place of its own, so it opens again on the tab
   * and row it was left on, and the screens it leads to (the settings, the
   * controls) come back to it, on the row that led away.
   *
   * While playing it has two tabs: Character, the screens that review and
   * manage the character, and System, the game's own options and the way out.
   * A spectator has no character to read, so the System rows stand alone.
   */
  showSystem(opts: { spectating: boolean; inGame: boolean; chat?: boolean; run?: (action: Action) => void }) {
    const again = () => this.showSystem(opts)
    const el = h('div', { class: 'popup menu game sysmenu' })
    el.append(h('div', { class: 'title' }, 'Orbrun'))
    const body = h('div', { class: 'body' })
    el.append(body)
    // drawn as the Character tab's commands are (`choiceRows`): crawl's tile, the label, the game's key on the right,
    // and what the row does on the line under the list (`clientHint`), so the two tabs read as one menu
    const choices: { label: string; key?: string; sub: string; tile?: string; sep?: boolean; run(): void }[] = []
    const add = (label: string, key: string | undefined, sub: string, tile: string | undefined, run: () => void, sep = false) => choices.push({ label, key, sub, tile, sep, run })
    const playing = opts.inGame && !opts.spectating
    // three runs under rules: the game (back to it, its own commands and screens), Orbrun (the pad, the settings),
    // and last the way out
    add('Resume', 'Esc', 'back to the dungeon, where you left it', 'CMD_MAP_EXIT_MAP', () => {})
    if (playing) {
      add(REPEAT_COMMAND.label, REPEAT_COMMAND.key, 'do the last thing again', 'CMD_REST', () => this.hooks.send(cm.input(REPEAT_COMMAND.key)))
      // crawl binds CMD_GAME_MENU to `~` and F1 (cmd-keys.h); Escape does nothing in the main view
      add('Game menu', 'F1', "crawl's own menu: saving, options, the lot", 'CMD_GAME_MENU', () => this.hooks.send(cm.input('~')))
      add(HELP_COMMAND.label, HELP_COMMAND.key, 'the manual, and what every key does', 'CMD_DISPLAY_COMMANDS', () => this.hooks.send(cm.input(HELP_COMMAND.key)))
    }
    if (opts.inGame && opts.chat !== false) add('Chat', 'F12', 'talk to whoever is watching', 'CMD_REPLAY_MESSAGES', () => this.hooks.onSystemAction('chat'))
    // 2D is out for now (VIEW_OPTIONS in servers.ts)
    if (playing && VIEW_OPTIONS) add('Toggle 2D / 3D view', undefined, 'the floor laid flat, or stood up around you', 'CMD_DISPLAY_MAP', () => this.hooks.onSystemAction('toggleRenderer'))
    add('Gamepad controls', undefined, 'what each button does, and how to change it', 'CMD_KEYBOARD', () => this.showBindings(this.hooks.padKind?.() ?? 'generic', again), true)
    add('Settings', undefined, "Orbrun's own options: the camera, the controls, the HUD", 'CMD_EDIT_PLAYER_TILE', () => this.showSettings(again))
    // a player saves (crawl's S, which asks first, then go_lobby brings the front end back); a spectator has nothing to
    // save and goes back to the Watch screen (`/watch/<server>`) the game was picked from
    if (playing) add('Save and exit', 'S', 'the game keeps; come back to it whenever', 'CMD_SAVE_GAME_NOW', () => this.hooks.send(cm.input('S')), true)
    else add(opts.spectating ? 'Stop watching' : 'Leave game', undefined, opts.spectating ? 'back to the list of games being played' : 'back to the front door', 'CMD_MAP_EXIT_MAP', () => this.hooks.onSystemAction('disconnect'), true)
    const items = this.choiceRows(choices)
    const ol = h('ol', { class: 'sysrows' }, ...items)
    body.append(ol)
    // a spectator sends no keys, so the character commands are the player's alone
    const run = playing ? opts.run : undefined
    const character = run ? this.choiceRows(this.commandChoices(CHARACTER_COMMANDS, run)) : []
    // the line is sized by every row of both tabs, so changing tab does not resize the dialog
    const hint = this.clientHint([...items, ...character])
    if (hint) el.append(hint)
    el.append(h('div', { class: 'more' }, '[Esc] resume'))
    el.classList.add('command-menu')
    if (!run) {
      this.openClientOverlay('system', el, items)
      // where it was left: the same row again, by its name, since which rows are drawn depends on the game
      const at = items.findIndex((it) => rowLabel(it) === this.systemAt)
      if (at > 0) this.setClientFocus(at)
      return
    }
    const characterPanel = h('ol', null, ...character)
    body.prepend(characterPanel)
    this.openClientOverlay('system', el, items)
    this.installTabs([
      { id: 'character', label: 'Character', hint: 'Review and manage · character, skills and spells', tile: 'CMD_DISPLAY_CHARACTER_STATUS', items: character, panel: characterPanel },
      { id: 'system', label: 'System', hint: 'Orbrun and the game · options, help and the way out', tile: 'CMD_GAME_MENU', items, panel: ol },
    ], 'system:', this.systemTab, (id) => { this.systemTab = id })
  }

  /**
   * Orbrun's settings over the game: the groups as rows, each opening its own
   * page (settings-panel.ts) under a Back, the way the Gamepad controls sheet
   * opens from the same menu (and from the Controls page). `back` is where the last Back lands, the pause menu
   * this was reached from.
   */
  showSettings(back?: () => void) {
    const again = () => this.showSettings(back)
    const el = h('div', { class: 'popup menu game command-menu settings-groups' })
    el.append(h('div', { class: 'title' }, 'Orbrun settings'))
    // the Start menu's rows (`choiceRows`), each group's own words on the line under the list
    const items = this.choiceRows([
      ...settingGroups().map((g) => ({ label: g.group, sub: g.hint, tile: SETTING_GROUP_TILES[g.group], run: () => this.showSettingsGroup(g.group, again) })),
      { label: 'Back', key: 'Esc', sub: 'back to the Start menu', tile: 'CMD_MAP_EXIT_MAP', sep: true, run: () => back?.() },
    ])
    el.append(h('div', { class: 'body' }, h('ol', null, ...items)))
    const hint = this.clientHint(items)
    if (hint) el.append(hint)
    el.append(this.clientFooter(false))
    this.openClientOverlay('settings', el, items, back)
    // where it was left: the group opened last is under the cursor again
    const at = items.findIndex((it) => rowLabel(it) === this.settingsAt)
    if (at > 0) this.setClientFocus(at)
  }

  /** the group opened last, so the settings come back to it */
  private settingsAt: string | null = null

  /** One group's settings (settings-panel.ts): its rows, then the Back to the group list. */
  private showSettingsGroup(group: SettingGroup, back: () => void) {
    this.settingsAt = group
    const panel = this.hooks.settingsPanel(
      group,
      () => {
        this.closeClientOverlay()
        back()
      },
      () => {
        this.closeClientOverlay()
        this.showBindings(this.hooks.padKind?.() ?? 'generic', () => this.showSettingsGroup(group, back))
      },
    )
    // the Start menu's look: what the lit row does goes on the line under the list, not in a letter before it
    panel.el.classList.add('popup', 'settings', 'command-menu')
    const hint = this.clientHint(panel.rows)
    if (hint) panel.el.querySelector('.body')!.after(hint)
    this.openClientOverlay('settings', panel.el, panel.rows, back)
  }

  /** A letter in the pause menu or the settings: the item with that hotkey, as in the game's menus. */
  clientOverlayHotkey(ch: string): boolean {
    const o = this.clientOverlay
    if (!o || this.clientOskOpen) return false
    const i = o.items.findIndex((it) => it.dataset.hotkey === ch)
    if (i < 0) return false
    this.setClientFocus(i)
    o.items[i].click()
    return true
  }

  showBindings(padKind: PadKind = 'generic', back?: () => void) {
    const el = h('div', { class: 'popup bindings-sheet ours' })
    el.append(h('div', { class: 'header' }, 'Gamepad controls'))
    el.append(controlsSheet(padKind))
    const close = h('div', { class: 'row action' }, h('span', { class: 'marker' }), h('span', { class: 'label' }, 'Close'))
    close.addEventListener('click', () => {
      this.closeClientOverlay()
      back?.()
    })
    el.append(close)
    this.openClientOverlay('bindings', el, [close], back)
  }
}

interface SpellBook {
  label: string
  spells: { letter: string; title: string; effect?: string; range_string?: string; range?: string; colour?: number; hotkey?: number; tile?: number }[]
}

/** A client menu row's name: its label, which is what a row is found by again when the menu is drawn afresh. */
function rowLabel(el: HTMLElement | undefined): string | null {
  if (!el) return null
  return (el.querySelector('.label') as HTMLElement | null)?.textContent ?? el.textContent ?? null
}

function keyName(c: CatalogueCommand): string {
  if (c.ck) return c.ck.replace(/^CK_/, '').replace(/_/g, ' ').toLowerCase()
  if (!c.key) return ''
  const code = c.key.charCodeAt(0)
  if (c.key === '\t') return 'Tab'
  if (c.key === '\r') return 'Enter'
  if (code === 27) return 'Esc'
  if (code < 32) return 'Ctrl-' + String.fromCharCode(64 + code)
  return c.key
}
