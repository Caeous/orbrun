import { cellKey, keyToXY, type CellKey, type Rect, type Scene, type SceneCell } from '@orbrun/scene'
import { bodyRect, insetFootprint, type BodyRect, type CellClass, type ClassAt, type Footprint, type FootprintOptions } from './footprint.js'

/**
 * The level as a dense grid, read off a `Scene` once per build: a class byte
 * per cell over the scene's bounds grown by one (so the void columns bordering
 * known space exist), the cell objects by index, and what the footprint rule
 * needs beside the cells: the doors hanging in a doorway, and the
 * upright features that lie flat under what stands on them.
 *
 * The footprints themselves are memoised by neighbourhood (`footprintAt`): a
 * cell's body and faces depend on the floor/solid pattern of the twenty cells
 * the rule reads (its eight neighbours, and the eight round each orthogonal
 * neighbour), so a level of thousands of cells asks for a few hundred distinct
 * patterns and the rest are lookups.
 */

/** Cell classes as the grid stores them. */
export const VOID = 0
export const FLOOR = 1
export const WALL = 2
const CLASS_NAME: CellClass[] = ['void', 'floor', 'wall']

/** The plus-shaped neighbourhood the footprint rule reads, as offsets: the 5x5 less its corners, less the cell itself. */
const REACH: [number, number][] = []
for (let dz = -2; dz <= 2; dz++)
  for (let dx = -2; dx <= 2; dx++) {
    if ((dx === 0 && dz === 0) || (Math.abs(dx) === 2 && Math.abs(dz) === 2) || (Math.abs(dx) === 2 && Math.abs(dz) === 1) || (Math.abs(dx) === 1 && Math.abs(dz) === 2)) continue
    REACH.push([dx, dz])
  }

export interface FootprintEntry {
  fp: Footprint
  rect: BodyRect | null
}

export class LevelGrid {
  readonly range: Rect
  readonly w: number
  readonly h: number
  readonly cls: Uint8Array
  readonly cells: (SceneCell | undefined)[]
  /** The doors hanging in a doorway, open or closed, and the heading each stands at (`framedDoors`). */
  readonly framed: Map<CellKey, number>
  /** The cells whose upright feature lies flat under what stands on it (`occupiedFeatures`). */
  readonly occupied: Set<CellKey>
  readonly classAt: ClassAt

  constructor(readonly scene: Scene) {
    const b = scene.bounds
    this.range = { left: b.left - 1, top: b.top - 1, right: b.right + 1, bottom: b.bottom + 1 }
    this.w = Math.max(0, this.range.right - this.range.left + 1)
    this.h = Math.max(0, this.range.bottom - this.range.top + 1)
    this.cls = new Uint8Array(this.w * this.h)
    this.cells = new Array(this.w * this.h)
    for (const c of scene.cells.values()) {
      const i = this.index(c.x, c.y)
      if (i < 0) continue
      this.cells[i] = c
      this.cls[i] = c.kind === 'unknown' ? VOID : c.occluder ? WALL : FLOOR
    }
    this.framed = framedDoors(scene)
    // a closed door in its doorway is a board as an open one is: the walls either side stand back from an opening
    for (const k of this.framed.keys()) {
      const { x, y } = keyToXY(k)
      const i = this.index(x, y)
      if (i >= 0) this.cls[i] = FLOOR
    }
    this.occupied = occupiedFeatures(scene, this.framed)
    this.classAt = (x, z) => {
      const i = this.index(x, z)
      return i < 0 ? 'void' : CLASS_NAME[this.cls[i]]
    }
  }

  /** The array index of cell (x, z), or -1 outside the range. */
  index(x: number, z: number): number {
    const ix = x - this.range.left, iz = z - this.range.top
    if (ix < 0 || iz < 0 || ix >= this.w || iz >= this.h) return -1
    return iz * this.w + ix
  }

  cell(x: number, z: number): SceneCell | undefined {
    const i = this.index(x, z)
    return i < 0 ? undefined : this.cells[i]
  }

  /** Whether the cell stands full height: wall, closed door, void, unknown. */
  isSolid(x: number, z: number): boolean {
    const i = this.index(x, z)
    return i < 0 || this.cls[i] === VOID || this.cls[i] === WALL
  }

  isVoid(x: number, z: number): boolean {
    const i = this.index(x, z)
    return i < 0 || this.cls[i] === VOID
  }

  /** The floor/solid pattern of the cells the footprint rule reads round (x, z), as one integer. */
  private code(x: number, z: number): number {
    let code = 0
    for (let i = 0; i < REACH.length; i++) {
      const [dx, dz] = REACH[i]
      if (this.classAt(x + dx, z + dz) === 'floor') code |= 1 << i
    }
    return code
  }

  /** The footprint and body rectangle of the solid cell at (x, z), from the memo. */
  footprintAt(x: number, z: number, fo: FootprintOptions, memo: Map<number, FootprintEntry>): FootprintEntry {
    const code = this.code(x, z)
    let e = memo.get(code)
    if (!e) {
      // evaluated on a stand-in grid carrying the pattern alone, so the entry is the pattern's and not the cell's
      const at: ClassAt = (px, pz) => {
        if (px === x && pz === z) return 'wall'
        const i = REACH.findIndex(([dx, dz]) => dx === px - x && dz === pz - z)
        if (i < 0) return 'wall'
        return code & (1 << i) ? 'floor' : 'wall'
      }
      e = { fp: insetFootprint(at, x, z, fo), rect: bodyRect(at, x, z, fo) }
      memo.set(code, e)
    }
    return e
  }
}

/**
 * The doors that hang in a doorway, open or closed, and the heading each
 * stands at.
 *
 * A door is a hole in a wall run, and the run tells the door which way it
 * faces: walls east and west of it and the doorway faces north/south (yaw 0,
 * the heading a billboard stands at when the camera looks down -z), walls
 * north and south and it faces east/west. A door with neither reads on past
 * the doors beside it, the other leaves of a double door or a gate, to
 * the walls that end the opening. A door with no run to read — a corner, an
 * opening broken through on both axes — has no plane to stand in and is left
 * to face the eye like any other fixture.
 *
 * A closed door counts as wall for its neighbours' runs (it is one, to
 * crawl), but in its own run it is a door like an open one.
 */
export function framedDoors(scene: Scene): Map<CellKey, number> {
  const solid = (x: number, y: number) => {
    const c = scene.cells.get(cellKey(x, y))
    return !c || c.kind === 'unknown' || c.occluder
  }
  const door = (c: SceneCell | undefined) => c?.feature?.type === 'door' && c.kind !== 'unknown'
  // past the doors beside it, which are leaves of the same gate, to the cell that ends the run
  const end = (x: number, y: number, dx: number, dy: number) => {
    do {
      x += dx
      y += dy
    } while (door(scene.cells.get(cellKey(x, y))))
    return solid(x, y)
  }
  const out = new Map<CellKey, number>()
  for (const c of scene.cells.values()) {
    if (!door(c)) continue
    let alongX = solid(c.x - 1, c.y) && solid(c.x + 1, c.y)
    let alongZ = solid(c.x, c.y - 1) && solid(c.x, c.y + 1)
    if (!alongX && !alongZ) {
      alongX = end(c.x, c.y, -1, 0) && end(c.x, c.y, 1, 0)
      alongZ = end(c.x, c.y, 0, -1) && end(c.x, c.y, 0, 1)
    }
    if (alongX === alongZ) continue
    out.set(cellKey(c.x, c.y), alongX ? 0 : Math.PI / 2)
  }
  return out
}

/**
 * The cells with an upright feature that lies back down on the floor for what
 * stands on it. A staircase's steps (or a gate's board) and whoever stands on
 * them are in the same place, and the steps and their black outline run right
 * through a monster, so the feature lies under the actor, as 2D draws it. A
 * thing that stands on the dungeon (`SceneCell.freestanding`: a fountain, a
 * statue, an altar) keeps standing: its board stands `FIXTURE_BACK` behind
 * whoever is there, so a rat on a fountain stands in front of the fountain.
 * Clouds and things in flight pass over a cell rather than stand on it, and
 * leave its feature standing. A door in its doorway (`framed`) stays up:
 * whoever is on it stands in its open middle, between the jambs, the player
 * too. The cell underfoot counts for any feature: the camera sits in the
 * middle of that sprite.
 */
export function occupiedFeatures(scene: Scene, framed?: ReadonlyMap<CellKey, number>): Set<CellKey> {
  const out = new Set<CellKey>()
  const upright = (k: CellKey) => {
    const c = scene.cells.get(k)
    return c?.stance === 'upright' && c.featureTile !== undefined && !framed?.has(k)
  }
  for (const b of scene.billboards) {
    if (b.kind === 'cloud' || b.kind === 'projectile') continue
    const k = cellKey(b.x, b.y)
    if (upright(k) && !scene.cells.get(k)?.freestanding) out.add(k)
  }
  if (scene.playerOnLevel) {
    const k = cellKey(scene.player.x, scene.player.y)
    if (upright(k)) out.add(k)
  }
  return out
}

/** Whether two sets hold the same keys. */
export function sameKeys(a: ReadonlySet<CellKey>, b: ReadonlySet<CellKey>): boolean {
  if (a.size !== b.size) return false
  for (const k of a) if (!b.has(k)) return false
  return true
}
