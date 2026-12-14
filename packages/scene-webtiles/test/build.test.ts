import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { initialState, reduce, type Monster, type ServerMessage } from '@orbrun/webtiles'
import { loadGamedata, type Gamedata } from '@orbrun/gamedata'
import { cellKey, emptyScene, monstersInView, type Scene } from '@orbrun/scene'
import { buildScene, enumMismatches, missingTileNames, CEILING_REACH, classifyFeature, stanceFor, standsFree, levelPresentation, gateFaces, isScenery, isVegetation, isExcludedFromList, monsterGroups, monsterSort, viewmodelFor, itemTileName } from '../src/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const gdRoot = join(here, 'fixtures', 'gamedata')
const version = readdirSync(gdRoot)[0]

async function fixtureGamedata(): Promise<Gamedata> {
  return loadGamedata({
    base: 'fixture://x',
    version,
    skipImages: true,
    io: {
      async fetchText(url) {
        const file = url.split('/').pop()!
        return readFileSync(join(gdRoot, version, file), 'utf8')
      },
      async loadImage() {
        throw new Error('no images in tests')
      },
    },
  })
}

function fixtureMessages(): ServerMessage[] {
  const text = readFileSync(join(here, '..', '..', 'webtiles', 'test', 'fixtures', 'cdi-0.34-watch.ndjson'), 'utf8')
  return text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).m as ServerMessage)
}

describe('gamedata loader', () => {
  let gd: Gamedata
  beforeAll(async () => {
    gd = await fixtureGamedata()
  })
  it('loads tile modules with increasing ranges', () => {
    const r = gd.ranges
    expect(r.floorMax).toBeGreaterThan(0)
    expect(r.wallMax).toBeGreaterThan(r.floorMax)
    expect(r.featMax).toBeGreaterThan(r.wallMax)
    expect(r.mainMax).toBeGreaterThan(r.featMax)
    expect(r.playerMax).toBeGreaterThan(r.mainMax)
    expect(r.firstTransparent).toBeGreaterThan(r.floorMax)
    expect(r.firstTransparent).toBeLessThan(r.wallMax)
  })
  it('resolves names and tile rects', () => {
    const down = gd.dngn.id('DNGN_STONE_STAIRS_DOWN')
    expect(down).toBeDefined()
    expect(gd.dngn.name(down!)).toBe('DNGN_STONE_STAIRS_DOWN')
    const rect = gd.tile(down!)
    expect(rect?.atlas).toBe('feat')
    expect(rect?.w).toBeGreaterThan(0)
    const floorVar = gd.dngn.id('FLOOR_GREY_DIRT_3')!
    expect(gd.dngn.baseName(floorVar)).toBe('FLOOR_GREY_DIRT')
  })
  it('names the first tile of a module, not the previous module sentinel', () => {
    // TILE_WALL_MAX and DNGN_TREE share an id; the tree is the tile
    const tree = gd.dngn.id('DNGN_TREE')!
    expect(tree).toBe(gd.ranges.wallMax)
    expect(gd.dngn.name(tree)).toBe('DNGN_TREE')
    expect(gd.dngn.baseName(gd.dngn.id('DNGN_TREE_3')!)).toBe('DNGN_TREE')
    expect(gd.dngn.name(gd.ranges.floorMax)).not.toMatch(/_MAX$/)
    expect(gd.main.name(gd.ranges.featMax)).toBe('UNRAND_AIR')
  })
  it('decodes flag words from the server enums', () => {
    const fg = gd.fg([531768, 268435456])
    expect(fg.value).toBe(531768 & 0xffff)
    expect(fg.FLYING).toBe(true)
    expect(fg.S_UNDER).toBe(false)
    const bg = gd.bg(947)
    expect(bg.value).toBe(947)
    expect(bg.UNSEEN).toBe(false)
  })
})

describe('classification', () => {
  it('needs two of three signals', () => {
    expect(classifyFeature('DNGN_STONE_STAIRS_DOWN', '>', 13)).toEqual({ type: 'stairs', dir: 'down' })
    expect(classifyFeature('DNGN_STONE_STAIRS_DOWN', '.', 1)?.type).toBe('stairs')
    // underfoot the glyph is `@`: the name and the minimap must agree, for a branch's own stairs too
    for (const kind of ['STONE', 'METAL', 'SHOALS', 'SLIMY', 'ZOT', 'SEALED', 'ONE_WAY']) {
      expect(classifyFeature(`DNGN_${kind}_STAIRS_DOWN`, '@', 13), kind).toEqual({ type: 'stairs', dir: 'down' })
      expect(classifyFeature(`DNGN_${kind}_STAIRS_UP`, '@', 12), kind).toEqual({ type: 'stairs', dir: 'up' })
    }
    expect(classifyFeature('DNGN_CLOSED_DOOR', '+', 5)).toEqual({ type: 'door', state: 'closed' })
    expect(classifyFeature('DNGN_ENTER_SHOP', undefined, 15)?.type).toBe('shop')
    expect(classifyFeature('DNGN_ALTAR_ZIN', '_', 15)).toEqual({ type: 'altar', god: 'zin' })
    expect(classifyFeature('DNGN_ENTER_LAIR', '>', 14)).toEqual({ type: 'portal' })
  })
  /**
   * Doors side by side wear crawl's gate art, and a spell aimed through them
   * draws its path over their glyph (`*`), leaving the name and the minimap's
   * door to say what they are. A gate is no portal.
   */
  it('reads the pieces of a gate as doors, on a spell\'s path too', () => {
    for (const [name, state] of [
      ['DNGN_GATE_OPEN_LEFT', 'open'],
      ['DNGN_VGATE_OPEN_MIDDLE_CRYPT', 'open'],
      ['DNGN_GATE_BROKEN_CLEAR_RIGHT', 'open'],
      ['DNGN_BROKEN_DOOR', 'open'],
      ['DNGN_GATE_CLOSED_MIDDLE', 'closed'],
      ['DNGN_VGATE_RUNED_UP', 'runed'],
      ['DNGN_GATE_SEALED_CLEAR_LEFT', 'sealed'],
    ] as const) {
      expect(classifyFeature(name, '*', 5)).toEqual({ type: 'door', state })
      expect(classifyFeature(name, state === 'open' ? "'" : '+', 5)?.type).toBe('door')
    }
  })
  it('the D:1 start square is the dungeon exit, an up stair, not a portal', () => {
    // under the player the glyph is `@`, so only the name and the minimap category vote (tileweb.cc _send_cell)
    const fx = JSON.parse(readFileSync(join(here, 'fixtures', 'cdi-git-newgame-d1-cell.json'), 'utf8'))
    expect(fx.cell.g).toBe('@')
    expect(fx.cell.mf).toBe(12) // MF_STAIR_UP
    expect(classifyFeature(fx.bgName, fx.cell.g, fx.cell.mf)).toEqual({ type: 'stairs', dir: 'up', exit: true })
    // seen from a distance the glyph is `<` (feature-data.h DCHAR_STAIRS_UP)
    expect(classifyFeature('DNGN_EXIT_DUNGEON', '<', 12)).toEqual({ type: 'stairs', dir: 'up', exit: true })
    // branch exits (feature-data.h BRANCH_EXIT: DCHAR_STAIRS_UP, MF_STAIR_UP) are up stairs underfoot too
    expect(classifyFeature('DNGN_EXIT_LAIR', '@', 12)).toEqual({ type: 'stairs', dir: 'up' })
    expect(classifyFeature('DNGN_EXIT_LAIR', '<', 12)).toEqual({ type: 'stairs', dir: 'up' })
    // portal exits (PORTAL_EXIT: DCHAR_ARCH, MF_PORTAL) stay portals
    expect(classifyFeature('DNGN_EXIT_ABYSS', '@', 23)).toEqual({ type: 'portal' })
  })
  it('a gate that leads back out is an exit, which crawl leaves by with <', () => {
    // tilepick.cc: DNGN_EXIT_ZOT wears RETURN_ZOT, the hells' exits RETURN_VESTIBULE, a bazaar's and a ziggurat's the plain PORTAL
    for (const name of ['DNGN_RETURN_ZOT', 'DNGN_RETURN_VESTIBULE', 'DNGN_RETURN_HELL', 'DNGN_EXIT_SEWER', 'DNGN_EXIT_CRUCIBLE', 'DNGN_PORTAL']) {
      expect(classifyFeature(name, '@', 23), name).toEqual({ type: 'portal', exit: true })
    }
    // the ways in, and the two exits crawl takes with > (terrain.cc feat_stair_direction)
    for (const name of ['DNGN_ENTER_ZOT_OPEN', 'DNGN_PORTAL_WIZARD_LAB', 'DNGN_ENTER_ABYSS', 'DNGN_EXIT_ABYSS', 'DNGN_EXIT_PANDEMONIUM', 'DNGN_TRANSIT_PANDEMONIUM']) {
      expect(classifyFeature(name, '@', 23), name).toEqual({ type: 'portal' })
    }
  })
  it("a shop in a vault's own art is a shop: the Crypt's Gilded Reliquary", () => {
    // crypt.des tiles its shop `dngn_gilded_reliquary`; underfoot only the name votes (MF_FEATURE says nothing)
    expect(classifyFeature('DNGN_GILDED_RELIQUARY', '@', 15)).toEqual({ type: 'shop' })
    expect(stanceFor('DNGN_GILDED_RELIQUARY', classifyFeature('DNGN_GILDED_RELIQUARY', '@', 15))).toBe('upright')
  })
  it('chooses stances', () => {
    // a way up stands; a way down lies in the floor, a block like a corpse
    expect(stanceFor('DNGN_STONE_STAIRS_DOWN', { type: 'stairs', dir: 'down' })).toBe('lying')
    expect(stanceFor('DNGN_STONE_STAIRS_DOWN_I', undefined)).toBe('lying')
    expect(stanceFor('DNGN_ENTER_LAIR', { type: 'stairs', dir: 'down', branch: true })).toBe('lying')
    expect(stanceFor('DNGN_STONE_STAIRS_UP_I', undefined)).toBe('upright')
    expect(stanceFor('DNGN_EXIT_DUNGEON', { type: 'stairs', dir: 'up', exit: true })).toBe('upright')
    expect(stanceFor('DNGN_ESCAPE_HATCH_DOWN', { type: 'hatch', dir: 'down' })).toBe('lying')
    expect(stanceFor('DNGN_ESCAPE_HATCH_UP', { type: 'hatch', dir: 'up' })).toBe('upright')
    expect(stanceFor('DNGN_ESCAPE_HATCH_DOWN', undefined)).toBe('lying')
    // what the player steps on or uses lies as a block too: traps (a shaft among them) and transporters
    expect(stanceFor('DNGN_TRAP_SHAFT', { type: 'hatch', dir: 'down' })).toBe('lying')
    expect(stanceFor('DNGN_TRAP_SHAFT', undefined)).toBe('lying')
    expect(stanceFor('DNGN_TRAP_ARROW', { type: 'trap' })).toBe('lying')
    expect(stanceFor('DNGN_TRAP_WEB', undefined)).toBe('lying')
    expect(stanceFor('DNGN_TRANSPORTER', { type: 'transporter' })).toBe('lying')
    expect(stanceFor('DNGN_TELEPORTER', undefined)).toBe('lying')
    // a landing is where a transporter puts you, and decorations are the floor's own
    expect(stanceFor('DNGN_TRANSPORTER_LANDING', undefined)).toBe('decal')
    expect(stanceFor('DNGN_DECORATIVE_FLOOR', undefined)).toBe('decal')
    expect(stanceFor('DNGN_ALTAR_ZIN', { type: 'altar' })).toBe('upright')
    expect(stanceFor('DNGN_GRANITE_STATUE', undefined)).toBe('upright')
    expect(stanceFor('DNGN_TREE', undefined)).toBe('upright')
    expect(stanceFor('DNGN_MANGROVE', undefined)).toBe('upright')
    // the standards a decorative floor plants (orcish, infernal, caliginous) are flags on poles
    expect(stanceFor('DNGN_ENSIGN_BEOGH', undefined)).toBe('upright')
    expect(stanceFor('DNGN_ENSIGN_GEHENNA', undefined)).toBe('upright')
    expect(stanceFor('DNGN_ENSIGN_DARK', undefined)).toBe('upright')
  })
  it('tells a feature that stands on the dungeon from one built into it', () => {
    // what stands in its cell: turned upright over a turning map
    expect(standsFree('DNGN_GRANITE_STATUE', undefined)).toBe(true)
    expect(standsFree('DNGN_ALTAR_ZIN', { type: 'altar' })).toBe(true)
    expect(standsFree('DNGN_BLUE_FOUNTAIN', { type: 'fountain', kind: 'blue' })).toBe(true)
    expect(standsFree('DNGN_TREE', undefined)).toBe(true)
    expect(standsFree('DNGN_ENSIGN_DARK', undefined)).toBe(true)
    // built in: doors and gates in any state, Zot's wall-bedded runelights,
    // and the stairs and hatches cut into the floor
    expect(standsFree('DNGN_CLOSED_DOOR', { type: 'door', state: 'closed' })).toBe(false)
    expect(standsFree('DNGN_OPEN_DOOR', { type: 'door', state: 'open' })).toBe(false)
    expect(standsFree('DNGN_GATE_RUNED_LEFT', { type: 'door', state: 'runed' })).toBe(false)
    expect(standsFree('DNGN_RUNELIGHT', undefined)).toBe(false)
    expect(standsFree('DNGN_STONE_STAIRS_DOWN', { type: 'stairs', dir: 'down' })).toBe(false)
    expect(standsFree('DNGN_ESCAPE_HATCH_UP', { type: 'hatch', dir: 'up' })).toBe(false)
    expect(standsFree('DNGN_ENTER_LAIR', { type: 'stairs', dir: 'down', branch: true })).toBe(false)
    // what lies on the floor stays lying: it is ground, not a thing in the cell
    expect(standsFree('DNGN_TRAP_ARROW', { type: 'trap' })).toBe(false)
    expect(standsFree('DNGN_TRAP_SHAFT', undefined)).toBe(false)
  })
  it('treats piles of debris and other stationary rubble as scenery', () => {
    expect(isScenery('pile of debris')).toBe(true)
    expect(isScenery('briar patch')).toBe(true)
    expect(isScenery('bush')).toBe(true)
    expect(isVegetation('pile of debris')).toBe(false)
    expect(isScenery('orc warrior')).toBe(false)
    expect(isScenery('orb of destruction')).toBe(false)
  })
  it('picks level presentation by branch', () => {
    expect(levelPresentation('Shoals').sky).toBe('open')
    expect(levelPresentation('Abyss').sky).toBe('dark')
    expect(levelPresentation('Dungeon').sky).toBe('none')
  })
})

describe('buildScene on a recorded level', () => {
  let gd: Gamedata
  beforeAll(async () => {
    gd = await fixtureGamedata()
  })
  it('stands a tree upright rather than laying it on the floor', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    const tree = gd.dngn.id('DNGN_TREE_2')!
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, g: '\u2663', t: { ...floor.t, bg: tree } })
    const cell = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    expect(cell.kind).toBe('feature')
    expect(cell.featureTile).toBe(tree)
    expect(cell.stance).toBe('upright')
    expect(cell.label).toBe('tree')
  })
  it('builds a wall dressed in feature art as a wall, not a picture on the floor', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    for (const name of ['STONE_SMOOTH_WALL_BEOGH', 'DNGN_DIMENSION_EDGE']) {
      const art = gd.dngn.id(name)!
      st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, g: '#', t: { ...floor.t, bg: art } })
      const wall = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
      expect(wall.kind, name).toBe('wall')
      expect(wall.occluder, name).toBe(true)
      expect(wall.wallTile, name).toBe(art)
    }
    // feature art on a decorative floor (Bailey's orcish standard, sent with the fountain glyph) stands in the room
    const ensign = gd.dngn.id('DNGN_ENSIGN_BEOGH')!
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, g: '\u2320', t: { ...floor.t, bg: ensign } })
    const standard = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    expect(standard.kind).toBe('feature')
    expect(standard.stance).toBe('upright')
  })
  it('gives an open door in a north–south gate the horizontal pieces its faces show, as a closed one has', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    const up = gd.dngn.id('DNGN_VGATE_OPEN_UP')!
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, g: "'", t: { ...floor.t, bg: up } })
    const cell = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    expect(cell.occluder).toBe(false)
    expect(cell.featureTile).toBe(up)
    expect(cell.faceTiles).toEqual({ w: gd.dngn.id('DNGN_GATE_OPEN_LEFT'), e: gd.dngn.id('DNGN_GATE_OPEN_RIGHT') })
  })
  it('names the water shorelines among the overlays, so 3D can leave the flat wave lines out', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    const water = gd.dngn.id('DNGN_SHALLOW_WATER')!
    const shore = gd.dngn.id('SHORE_N')!
    const wave = gd.dngn.id('DNGN_WAVE_N')!
    const murky = gd.dngn.id('MURKY_WAVE_NW')!
    const deep = gd.dngn.id('WAVE_DEEP_N')!
    const ink = gd.dngn.id('WAVE_INK_FULL')!
    const shadow = gd.dngn.id('DNGN_WALL_SHADOW')!
    // the runs stand in dc-floor.txt order, with the colour variations of the
    // shallow border between its base tiles and the murky set
    expect(murky).toBeGreaterThan(wave + 8)
    const green = wave + 8
    // the shoals water tiles sit between the murky borders and the deep waves: floors, not shorelines
    const shoals = gd.dngn.id('SHOALS_SHALLOW_WATER')!
    const ov = [shore, wave, green, murky, shoals, deep, ink, shadow]
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, t: { ...floor.t, bg: water, ov } })
    const cell = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    for (const o of ov) expect(cell.overlays).toContain(o)
    expect(cell.shorelines).toEqual([shore, wave, green, murky, deep, ink])
    expect(cell.shorelines).not.toContain(shoals)
    expect(cell.wallShadows).toEqual([shadow])
  })
  it('names the travel-exclusion marks as translucent, on a floor and on a wall face, so 3D blends them instead of alpha-testing them to black', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const excl = gd.dngn.id('TRAVEL_EXCLUSION_BG')!
    const centre = gd.dngn.id('TRAVEL_EXCLUSION_CENTRE_BG')!
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    const wall = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value >= gd.ranges.floorMax && gd.bg(c.t.bg).value < gd.ranges.wallMax)!
    // enums.js bg_flags: TRAV_EXCL 0x00400000, EXCL_CTR 0x00800000
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, t: { ...floor.t, bg: gd.bg(floor.t!.bg).value | 0x00800000 } })
    st.map.cells.set(cellKey(wall.x, wall.y), { ...wall, t: { ...wall.t, bg: gd.bg(wall.t!.bg).value | 0x00400000 } })
    const scene = buildScene(st, gd)
    const f = scene.cells.get(cellKey(floor.x, floor.y))!
    expect(f.overlays).toContain(centre)
    expect(f.translucent).toEqual([centre])
    const w = scene.cells.get(cellKey(wall.x, wall.y))!
    expect(w.wallOverlays).toContain(excl)
    expect(w.translucent).toEqual([excl])
  })
  it('names the targeter landing wash as translucent, so 3D blends it instead of alpha-testing it away', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const landing = gd.dngn.id('LANDING')!
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, t: { ...floor.t, ov: [...(floor.t!.ov ?? []), landing] } })
    const f = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    expect(f.overlays).toContain(landing)
    expect(f.translucent).toEqual([landing])
  })
  it('names a shop by its wares, the only thing the tile says about it (tilepick.cc tileidx_shop)', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const floor = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax)!
    const shop = gd.dngn.id('SHOP_WEAPONS')
    expect(shop).toBeDefined()
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, mf: 15, t: { ...floor.t, bg: shop } })
    const cell = buildScene(st, gd).cells.get(cellKey(floor.x, floor.y))!
    expect(cell.feature).toEqual({ type: 'shop' })
    // the shopkeeper's own name (shopping.cc `shop_name`) is never sent per square
    expect(cell.label).toBe('weapon shop')
  })
  it('builds a scene with walls, floors and monsters', () => {
    const st = initialState()
    let best = 0
    let scene = buildScene(st, gd)
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg === 'map' || m.msg === 'player') {
        const s = buildScene(st, gd)
        const n = monstersInView(s).length
        if (n >= best) {
          best = n
          scene = s
        }
      }
    }
    expect(scene.playerOnLevel).toBe(true)
    const kinds = new Map<string, number>()
    for (const c of scene.cells.values()) kinds.set(c.kind, (kinds.get(c.kind) || 0) + 1)
    expect(kinds.get('floor')).toBeGreaterThan(50)
    expect(kinds.get('wall')).toBeGreaterThan(20)
    const under = scene.cells.get(cellKey(scene.player.x, scene.player.y))
    expect(under?.kind).not.toBe('unknown')
    expect(under?.visibility).toBe('visible')
    const mons = monstersInView(scene)
    expect(mons.length).toBeGreaterThan(0)
    expect(mons.every((m) => scene.cells.get(cellKey(m.x, m.y))?.visibility === 'visible')).toBe(true)
    // the player's own doll is not a monster
    expect(mons.some((m) => m.x === scene.player.x && m.y === scene.player.y)).toBe(false)
    expect(scene.level.ceilingTile).not.toBeNull()
    // a per-cell ceiling always names a wall type standing within reach of that cell
    let roofed = 0
    for (const c of scene.cells.values()) {
      if (c.ceilingTile === undefined) continue
      roofed++
      let near = false
      for (let dy = -CEILING_REACH; dy <= CEILING_REACH && !near; dy++)
        for (let dx = -CEILING_REACH; dx <= CEILING_REACH && !near; dx++) {
          const w = scene.cells.get(cellKey(c.x + dx, c.y + dy))
          if (w?.kind === 'wall' && w.wallTile !== undefined && gd.modules.wall.basetile(w.wallTile) === c.ceilingTile) near = true
        }
      expect(near).toBe(true)
    }
    // walls are never roofed
    expect([...scene.cells.values()].some((c) => c.occluder && c.ceilingTile !== undefined)).toBe(false)
    void roofed
  })

  it('reuses the lids of the last build when the walls stood, and votes again when they moved', () => {
    const st = initialState()
    let scene: Scene = emptyScene()
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg === 'map' || m.msg === 'player') scene = buildScene(st, gd, { previous: scene })
      if (st.map.cells.size > 800) break
    }
    const lids = (s: Scene) => [...s.cells.values()].map((c) => [c.x, c.y, c.ceilingTile ?? -1].join(','))
    const fresh = buildScene(st, gd)
    const reused = buildScene(st, gd, { previous: scene })
    expect(lids(reused)).toEqual(lids(fresh))
    expect(fresh.cells.size).toBeGreaterThan(100)
    // a new wall: the lids are voted again, and match a build from nothing
    const wallCell = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value >= gd.ranges.floorMax && gd.bg(c.t.bg).value < gd.ranges.wallMax)!
    const other = [...st.map.cells.values()].find((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax && Math.abs(c.x - wallCell.x) > 10)!
    st.map.cells.set(cellKey(other.x, other.y), { ...other, t: { ...other.t, bg: wallCell.t!.bg } })
    const changed = buildScene(st, gd, { previous: reused })
    expect(lids(changed)).toEqual(lids(buildScene(st, gd)))
  })

  it('roofs no cell in bookcases, torches or windows while there is masonry to roof it with', () => {
    const st = initialState()
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (st.map.cells.size > 800) break
    }
    const isWall = (bg: unknown) => {
      const v = gd.bg(bg as number).value
      return v >= gd.ranges.floorMax && v < gd.ranges.wallMax
    }
    const walls = [...st.map.cells.values()].filter((c) => c.t?.bg && isWall(c.t.bg))
    expect(walls.length).toBeGreaterThan(50)
    for (const name of ['WALL_CRYSTAL_BOOKCASE', 'WALL_STUDIO', 'WALL_STONE_MAGIC_SHELF', 'WALL_BRICK_DARK_2_TORCH', 'DNGN_TRANSPARENT_STONE', 'WALL_BARS_RED']) {
      const fitting = gd.dngn.id(name)!
      expect(fitting, name).toBeDefined()
      // two walls in three: more of the fitting than of the masonry, and whole runs of it
      const dressed = walls.filter((_, i) => i % 3 !== 0)
      for (const c of dressed) st.map.cells.set(cellKey(c.x, c.y), { ...c, t: { ...c.t, bg: fitting } })
      const scene = buildScene(st, gd)
      expect(scene.level.ceilingTile, name).not.toBe(fitting)
      expect([...scene.cells.values()].some((c) => c.ceilingTile === fitting), name).toBe(false)
      // a level built of nothing else is roofed in it all the same
      for (const c of walls) st.map.cells.set(cellKey(c.x, c.y), { ...c, t: { ...c.t, bg: fitting } })
      expect(buildScene(st, gd).level.ceilingTile, name).toBe(fitting)
      for (const c of walls) st.map.cells.set(cellKey(c.x, c.y), c)
    }
  })

  it('keeps the layout revision while only monsters, light and cursors change', () => {
    const st = initialState()
    let scene: Scene = emptyScene()
    // play the recording until a monster is in view; every `map` or `player` is a build, as the session does it
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg === 'map' || m.msg === 'player') scene = buildScene(st, gd, { previous: scene })
      if (m.msg === 'map' && scene.playerOnLevel && monstersInView(scene).length > 0) break
    }
    expect(monstersInView(scene).length).toBeGreaterThan(0)
    expect(scene.layoutRevision).toBeGreaterThan(0)
    expect(scene.layoutRevision).toBeLessThanOrEqual(scene.revision)
    // the same state again: a new revision, the same layout
    const again = buildScene(st, gd, { previous: scene })
    expect(again.revision).toBe(scene.revision + 1)
    expect(again.layoutRevision).toBe(scene.layoutRevision)
    // a monster stepping onto another floor cell moves nothing in the level
    const mc = [...st.map.cells.values()].find((c) => c.mon && c.t?.fg)!
    const mon = { x: mc.x, y: mc.y }
    const spots = [...st.map.cells.values()].filter((c) => c.t?.bg && gd.bg(c.t.bg).value < gd.ranges.floorMax && !c.mon && !(c.x === st.player.pos.x && c.y === st.player.pos.y))
    const dest = spots[0]
    st.map.cells.set(cellKey(dest.x, dest.y), { ...dest, mon: mc.mon, t: { ...dest.t, fg: mc.t!.fg, doll: mc.t!.doll, mcache: mc.t!.mcache } })
    st.map.cells.set(cellKey(mon.x, mon.y), { ...mc, mon: undefined, t: { ...mc.t, fg: 0, doll: undefined, mcache: undefined } })
    const moved = buildScene(st, gd, { previous: again })
    expect(moved.revision).toBe(again.revision + 1)
    expect(moved.layoutRevision).toBe(again.layoutRevision)
    // a floor cell becoming a tree is the level changing
    const tree = gd.dngn.id('DNGN_TREE_2')!
    const floor = spots[1]
    st.map.cells.set(cellKey(floor.x, floor.y), { ...floor, g: '\u2663', t: { ...floor.t, bg: tree } })
    const grown = buildScene(st, gd, { previous: moved })
    expect(grown.layoutRevision).toBe(grown.revision)
    // the player stepping moves nothing in the level either: the light, the lowered walls and the feature
    // underfoot are the renderer's to follow, not the layout's
    st.player.pos = { x: st.player.pos.x + 1, y: st.player.pos.y }
    const stepped = buildScene(st, gd, { previous: grown })
    expect(stepped.revision).toBe(grown.revision + 1)
    expect(stepped.layoutRevision).toBe(grown.layoutRevision)
  })

  it('carries what the official client paints on a cell', () => {
    const st = initialState()
    const from = gd.icons.id('TRAVEL_PATH_FROM')!
    const to = gd.icons.id('TRAVEL_PATH_TO')!
    const blood = gd.dngn.id('BLOOD')!
    const bloodN = gd.tileCount(blood)
    const shadow = gd.dngn.id('DNGN_WALL_SHADOW')!
    const shadowDark = gd.dngn.id('DNGN_WALL_SHADOW_DARK')!
    const shadowN = gd.tileCount(shadow)
    expect(shadowN).toBe(7) // W, NW corner, N, NE corner, E, W with open NW, E with open NE (tilecell.cc)
    let trail = 0
    let bloody = 0
    let shadows = 0
    let badges = 0
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg !== 'map') continue
      const scene = buildScene(st, gd)
      for (const mc of st.map.cells.values()) {
        const cell = scene.cells.get(cellKey(mc.x, mc.y))!
        const tt = mc.t?.travel_trail || 0
        if (tt) {
          // the step in and the step out, as arrow icons above everything
          const want: number[] = []
          if (tt & 0xf) want.push(from + (tt & 0xf) - 1)
          if (tt & 0xf0) want.push(to + ((tt & 0xf0) >> 4) - 1)
          for (const w of want) expect(cell.icons).toContain(w)
          // the same arrows as headings of travel: 1 S, 2 SW ... 8 SE, so index + 3 mod 8 is the way in
          if (tt & 0xf) expect(cell.trail?.from).toBe(((tt & 0xf) + 3) % 8)
          if (tt & 0xf0) expect(cell.trail?.to).toBe((((tt & 0xf0) >> 4) + 7) % 8)
          trail++
        } else if (cell.icons) {
          for (const i of cell.icons) expect(i < from || i >= to + 8).toBe(true)
        }
        if (mc.t?.bloody && cell.kind === 'floor') {
          const seed = mc.t.flv?.s ?? 0
          expect(cell.overlays).toContain(blood + (seed % bloodN))
          bloody++
        }
        if (mc.t?.ov?.length && cell.kind === 'floor') {
          // server overlays (wall shadows) survive on floor cells, and the
          // shadows among them are named so 3D can leave them out
          for (const o of mc.t.ov) {
            if (o <= 0 || o >= gd.ranges.featMax) continue
            expect(cell.overlays).toContain(o)
            const isShadow = (o >= shadow && o < shadow + shadowN) || (o >= shadowDark && o < shadowDark + shadowN)
            expect(cell.wallShadows?.includes(o) ?? false).toBe(isShadow)
            if (isShadow) shadows++
          }
        }
      }
      for (const b of scene.billboards) if (b.statusIcons?.length) badges++
    }
    expect(trail).toBeGreaterThan(0)
    expect(bloody).toBeGreaterThan(0)
    expect(shadows).toBeGreaterThan(0)
    expect(badges).toBeGreaterThan(0)
  })

  it('draws no decoration by a name the server does not publish', () => {
    // the guard that would have caught SOMETHING_UNDER: a renamed tile stops
    // being drawn silently, so every name in the tables is checked at load
    expect(missingTileNames(gd)).toEqual([])
  })

  it('finds the client constants in step with a real enums.js', () => {
    // enums.js lists no PAGED_INVENTORY, which menu.h has: no warning for that
    expect(enumMismatches(gd)).toEqual([])
    const menu_flag = { ...(gd.enums.menu_flag as Record<string, number>), PAGED_INVENTORY: 0x100000 }
    expect(enumMismatches({ ...gd, enums: { ...gd.enums, menu_flag } } as Gamedata)).toEqual(['enums.js menu_flag.PAGED_INVENTORY = 1048576, client assumes 2097152'])
  })

  it('badges the "something under" flag with the icon the server has, whatever it is called', () => {
    // 0.34 and earlier publish one SOMETHING_UNDER icon; master splits it into
    // ITEM_STACK_1..3 with S_UNDER / _GOOD / _ARTEFACT. Either way a monster or
    // item standing on a pile gets the badge.
    const under = gd.icons.id('ITEM_STACK_1') ?? gd.icons.id('SOMETHING_UNDER')
    expect(under).toBeDefined()
    const st = initialState()
    let seen = 0
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg !== 'map') continue
      let flagged = 0
      for (const mc of st.map.cells.values()) if (gd.fg(mc.t?.fg).S_UNDER) flagged++
      if (!flagged) continue
      for (const b of buildScene(st, gd).billboards) for (const i of b.statusIcons || []) if (i.tile === under) seen++
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('lays corpses on the floor and stands every other item up', () => {
    const st = initialState()
    let corpses = 0
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg !== 'map') continue
      for (const b of buildScene(st, gd).billboards) {
        if (b.kind !== 'item') continue
        const corpse = / corpse$/.test(b.name ?? '')
        if (corpse) corpses++
        expect(!!b.lying).toBe(corpse)
      }
    }
    // the black mamba corpse in cdi-0.34-watch.ndjson
    expect(corpses).toBeGreaterThan(0)
  })

  it('marks the net and the web as whole-cell badges and every corner badge as not', () => {
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const me = st.map.cells.get(cellKey(st.player.pos.x, st.player.pos.y))!
    // enums.js fg_flags: NET 0x00800000 and WEB 0x01000000 in the first word, POISON [0, 0x08000000] in the second (0.34)
    const fg = [gd.fg(me.t!.fg!).value | 0x00800000 | 0x01000000, 0x08000000]
    st.map.cells.set(cellKey(me.x, me.y), { ...me, t: { ...me.t, fg } })
    const player = buildScene(st, gd).billboards.find((b) => b.kind === 'player')!
    const full = (player.statusIcons || []).filter((i) => i.full).map((i) => i.tile)
    expect(full).toEqual([gd.icons.id('TRAP_NET'), gd.icons.id('TRAP_WEB')])
    const corner = (player.statusIcons || []).filter((i) => !i.full).map((i) => i.tile)
    expect(corner).toContain(gd.icons.id('POISON'))
  })

  it('pins the damage bar to the top of the frame and leaves every other badge where WebTiles puts it', () => {
    const st = initialState()
    const mdam = new Set(['MDAM_LIGHTLY_DAMAGED', 'MDAM_MODERATELY_DAMAGED', 'MDAM_HEAVILY_DAMAGED', 'MDAM_SEVERELY_DAMAGED', 'MDAM_ALMOST_DEAD'].map((n) => gd.icons.id(n)!))
    let bars = 0
    let others = 0
    for (const m of fixtureMessages()) {
      reduce(st, m)
      if (m.msg !== 'map') continue
      for (const b of buildScene(st, gd).billboards) {
        for (const i of b.statusIcons || []) {
          if (mdam.has(i.tile)) {
            expect(i.at).toBe('top')
            expect(b.damage).not.toBe('uninjured')
            bars++
          } else {
            expect(i.at).toBeUndefined()
            others++
          }
        }
      }
    }
    expect(bars).toBeGreaterThan(0)
    expect(others).toBeGreaterThan(0)
  })
})

describe('monster list grouping (monster_list.js)', () => {
  const mon = (name: string, att: number, avghp: number, type: number, extra: Partial<Monster> = {}): Monster => ({ name, plural: name + 's', att, type, typedata: { avghp }, ...extra })
  const sceneWith = (mons: { x: number; y: number; m: Monster; visible?: boolean }[]): Scene => {
    const scene = emptyScene()
    scene.playerOnLevel = true
    for (const { x, y, m, visible } of mons) {
      scene.cells.set(cellKey(x, y), { x, y, kind: 'floor', visibility: visible === false ? 'remembered' : 'visible', occluder: false, floorTile: 1, flags: { water: false, lava: false, excluded: false, travelTrail: false, newStair: false, cursor: false, outOfRange: false, magicMapped: false } })
      scene.billboards.push({ x, y, tile: 1, kind: 'monster', height: 1, name: m.name, ref: m })
    }
    return scene
  }

  it('sorts as monster_info::less_than: attitude, average hp desc, type desc, name', () => {
    const rat = mon('rat', 0, 5, 10)
    const ogre = mon('ogre', 0, 40, 50)
    const friend = mon('ally', 4, 60, 70)
    expect(monsterSort(ogre, rat)).toBe(-1)
    expect(monsterSort(rat, friend)).toBe(-1)
    expect(monsterSort(rat, mon('rat', 0, 5, 10))).toBe(0)
    // named monsters (with a client id) never combine, and come before unnamed ones of the same kind
    expect(monsterSort(mon('rat', 0, 5, 10, { clientid: 1 }), mon('rat', 0, 5, 10, { clientid: 2 }))).toBe(-1)
    expect(monsterSort(rat, mon('rat', 0, 5, 10, { clientid: 1 }))).toBe(1)
  })

  it('groups equal monsters into one row and leaves out no-experience monsters', () => {
    const scene = sceneWith([
      { x: 1, y: 1, m: mon('jackal', 0, 8, 20) },
      { x: 2, y: 1, m: mon('jackal', 0, 8, 20) },
      { x: 3, y: 1, m: mon('ogre', 0, 40, 50) },
      { x: 4, y: 1, m: mon('plant', 0, 10, 60, { typedata: { avghp: 10, no_exp: true } }) },
      { x: 5, y: 1, m: mon('kraken tentacle', 0, 10, 61, { typedata: { avghp: 10, no_exp: true } }) },
      { x: 6, y: 1, m: mon('bat', 0, 3, 5), visible: false },
    ])
    const groups = monsterGroups(scene)
    expect(groups.map((g) => g.map((b) => b.name))).toEqual([['ogre'], ['kraken tentacle'], ['jackal', 'jackal']])
    expect(isExcludedFromList(mon('plant', 0, 1, 1, { typedata: { no_exp: true } }))).toBe(true)
    expect(isExcludedFromList(mon('active ballistomycete', 0, 1, 1, { typedata: { no_exp: true } }))).toBe(false)
  })
})

describe('viewmodel', () => {
  it('resolves the wielded weapon and the off-hand item from their inventory slots', () => {
    const st = initialState()
    st.player.weapon_index = 0
    st.player.offhand_index = 3
    st.player.inv[0] = { slot: 0, name: '+0 war axe', tile: [3672] }
    st.player.inv[3] = { slot: 3, name: '+1 kite shield', tile: [{ t: 4000, tex: 4 }, { t: 4001, tex: 4, ymax: 20 }] }
    const vm = viewmodelFor(st)
    expect(vm.weapon).toEqual({ layers: [{ tile: 3672 }], name: '+0 war axe' })
    expect(vm.offhand).toEqual({ layers: [{ tile: 4000, layer: '4' }, { tile: 4001, layer: '4', ymax: 20 }], name: '+1 kite shield' })
  })
  it('leaves a hand empty when unarmed, when the server publishes no off hand, or when the slot has no tile', () => {
    const st = initialState()
    expect(viewmodelFor(st)).toEqual({ weapon: null, offhand: null })
    st.player.weapon_index = 2
    st.player.inv[2] = { slot: 2, name: 'a stick' }
    expect(viewmodelFor(st).weapon).toBeNull()
  })
  it('finds the watched player\'s weapon in the recorded session, and the shield from the paperdoll', async () => {
    const gd = await fixtureGamedata()
    const st = initialState()
    for (const m of fixtureMessages()) reduce(st, m)
    const vm = viewmodelFor(st, gd)
    expect(vm.weapon).not.toBeNull()
    expect(vm.weapon!.layers.length).toBeGreaterThan(0)
    expect(vm.weapon!.name).toBe(st.player.inv[st.player.weapon_index].name)
    // 0.34 publishes no off-hand slot for armour; the doll's HAND2 part is the shield
    expect(st.player.offhand_index).toBe(-1)
    expect(vm.offhand?.name).toMatch(/^HAND2_/)
    expect(vm.offhand?.layers[0].layer).toBe(String(gd.enums.texture.PLAYER))
    // without gamedata nothing is guessed
    expect(viewmodelFor(st).offhand).toBeNull()
  })
})

describe('itemTileName', () => {
  it('reads the tile the server sent back as words: the class, "of" its type, sprite-set suffixes dropped', () => {
    expect(itemTileName('WPN_DAGGER')).toBe('dagger')
    expect(itemTileName('WPN_DAGGER_MAGIC')).toBe('dagger')
    expect(itemTileName('WPN_DAGGER_RANDART')).toBe('dagger')
    expect(itemTileName('WPN_GREAT_MACE')).toBe('great mace')
    expect(itemTileName('ARM_ROBE_RANDART_1')).toBe('robe')
    expect(itemTileName('MI_ARROW_STEEL_MAGIC')).toBe('steel arrow')
    expect(itemTileName('MI_DART_POISONED')).toBe('poisoned dart')
    expect(itemTileName('MI_LARGE_ROCK0')).toBe('large rock')
    expect(itemTileName('MI_THROWING_NET3')).toBe('throwing net')
    expect(itemTileName('GOLD04')).toBe('gold')
    expect(itemTileName('FOOD_RATION_2')).toBe('ration')
    expect(itemTileName('MISC_LAMP_OF_FIRE_INERT')).toBe('lamp of fire')
    expect(itemTileName('CORPSE_BAT')).toBe('bat corpse')
    expect(itemTileName('GEM_ORC_1')).toBe('gem')
    expect(itemTileName('TALISMAN_SNAKE')).toBe('talisman')
    expect(itemTileName('STAFF_OFFSET_2')).toBe('staff')
    expect(itemTileName('WAND_FLAME')).toBe('wand of flame')
    expect(itemTileName('WAND_OFFSET_3')).toBe('wand')
    expect(itemTileName('SCR_IDENTIFY')).toBe('scroll of identify')
    expect(itemTileName('SCROLL')).toBe('scroll')
    expect(itemTileName('AMU_THE_GOURMAND')).toBe('amulet of the gourmand')
    expect(itemTileName('AMU_NORMAL_OFFSET_12')).toBe('amulet')
    expect(itemTileName('RING_RANDART_OFFSET_2')).toBe('ring')
    expect(itemTileName('RING_PROTECTION_FROM_FIRE')).toBe('ring of protection from fire')
    expect(itemTileName('POTION_OFFSET_5')).toBe('potion')
    expect(itemTileName('UNSEEN_POTION')).toBe('potion')
    expect(itemTileName('BOOK_17')).toBe('book')
    expect(itemTileName('PARCHMENT_SINGLE_FIRE_HIGH')).toBe('parchment')
    expect(itemTileName('ARM_LEATHER_ARMOUR')).toBe('leather armour')
    expect(itemTileName(undefined)).toBe('')
  })
  it('names every item tile in the fixture gamedata from its base', async () => {
    const gd = await fixtureGamedata()
    for (let id = gd.ranges.featMax; id < gd.ranges.mainMax; id++) {
      const n = gd.main.baseName(id)
      if (!n) continue
      const w = itemTileName(n)
      expect(w, n).toMatch(/^[a-z][a-z0-9 ]*$/)
    }
    expect(itemTileName(gd.main.baseName(gd.main.id('WPN_DAGGER_MAGIC')!))).toBe('dagger')
  })
})

describe('gate faces', () => {
  it('shows each side of a row of doors the gate piece a player standing there sees', async () => {
    const gd = await fixtureGamedata()
    const id = (n: string) => gd.dngn.id('DNGN_' + n)!
    const [left, mid, right] = [id('GATE_CLOSED_LEFT'), id('GATE_CLOSED_MIDDLE'), id('GATE_CLOSED_RIGHT')]
    // east–west: from the south as drawn, from the north the ends trade places
    expect(gateFaces(gd, 'DNGN_GATE_CLOSED_LEFT')).toEqual({ n: right })
    expect(gateFaces(gd, 'DNGN_GATE_CLOSED_MIDDLE')).toBeUndefined()
    expect(gateFaces(gd, 'DNGN_GATE_CLOSED_RIGHT')).toEqual({ n: left })
    // north–south: the top-down pieces become the upright ones on either side
    expect(gateFaces(gd, 'DNGN_VGATE_CLOSED_UP')).toEqual({ w: left, e: right })
    expect(gateFaces(gd, 'DNGN_VGATE_CLOSED_MIDDLE')).toEqual({ w: mid, e: mid })
    expect(gateFaces(gd, 'DNGN_VGATE_CLOSED_DOWN')).toEqual({ w: right, e: left })
    // every set keeps to its own art: runed, clear, crypt
    expect(gateFaces(gd, 'DNGN_VGATE_RUNED_CLEAR_UP')).toEqual({ w: id('GATE_RUNED_CLEAR_LEFT'), e: id('GATE_RUNED_CLEAR_RIGHT') })
    expect(gateFaces(gd, 'DNGN_VGATE_CLOSED_DOWN_CRYPT')).toEqual({ w: id('GATE_CLOSED_RIGHT_CRYPT'), e: id('GATE_CLOSED_LEFT_CRYPT') })
    expect(gateFaces(gd, 'DNGN_CLOSED_DOOR')).toBeUndefined()
  })
})
