import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  type Material,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  Path,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  RepeatWrapping,
  Scene,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import type { Tone } from '../../ui/Label'
import { gapAround, nameWidth, type Rect, roomyScale, seatsOf, tappable, untangled } from './layout'
import { type RoomInput, stripHalf } from './room'

// The dining room in 3D (ADR-025). Everything is built with code from the catalog's geometry: no
// downloaded models or textures, so there are no licenses to track and nothing to fetch without
// internet. It is a still picture: a frame is drawn only when something changes (a table, the
// size, the theme, the angle), so it does not use the battery while nobody touches it.
//
// The scene says nothing on its own: number, state, time and total are HTML buttons placed over
// each table (`rects`), as in the 2D plan. In meters; the plan's x is x and its y is z.

type Table = RoomInput['tables'][number]
type Element = RoomInput['elements'][number]

export interface View {
  /** Drawing size in CSS px: wider than the container if the tables would not fit a finger. */
  width: number
  height: number
  /** Where each table's top is seen, in px. */
  rects: Map<string, Rect & { depth: number }>
  /** Where each text of the plan goes, in px. */
  texts: Map<string, { x: number; y: number }>
}

const M = 0.01
const TABLE_TOP = 75
const BAR_TOP = 105
const WALL = 230
/** How high the camera looks from. A phone looks from higher: more room between the rows. */
const PITCH = (54 * Math.PI) / 180
const PHONE_PITCH = (63 * Math.PI) / 180
const PHONE = 600
/** How far the chairs go around a table, in cm. */
const AROUND = 34
/** The closest a zone is drawn, whatever its size (the 2D plan has the same kind of limit). */
const MAX_PX_PER_M = 170
const UP = new Vector3(0, 1, 0)

/** Drawing with the processor instead of a graphics chip (Chrome, Windows and Linux). */
const SOFTWARE = /swiftshader|basic render|llvmpipe|software/i
const SLOW_FRAME_MS = 150

const topOf = (t: Pick<Table, 'shape'>) => (t.shape === 'bar' ? BAR_TOP : TABLE_TOP)
const TOKEN: Record<Tone, string> = {
  free: '--free-strong',
  progress: '--progress-strong',
  warning: '--alert-strong',
  action: '--action-strong',
  neutral: '--neutral-strong',
}

/** Repeatable planks drawn on a canvas: wood without downloading a photo. */
function plankTexture(planks: number, seams: boolean): CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const c = canvas.getContext('2d') as CanvasRenderingContext2D
  // A fixed sequence: the floor looks the same on every device and in every capture.
  let seed = 7
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const h = size / planks
  for (let i = 0; i < planks; i++) {
    const light = 226 + random() * 26
    c.fillStyle = `rgb(${light}, ${light - 3}, ${light - 7})`
    c.fillRect(0, i * h, size, h)
    for (let g = 0; g < 26; g++) {
      const y = i * h + random() * h
      c.strokeStyle = `rgba(80, 50, 20, ${0.03 + random() * 0.07})`
      c.lineWidth = 0.6 + random() * 1.4
      c.beginPath()
      c.moveTo(0, y)
      // Both ends at the same height, so the texture repeats without a visible cut.
      c.bezierCurveTo(size / 3, y + random() * 7 - 3, (2 * size) / 3, y + random() * 7 - 3, size, y)
      c.stroke()
    }
    if (seams) {
      c.fillStyle = 'rgba(50, 30, 10, 0.32)'
      c.fillRect(0, i * h, size, 1.6)
      c.fillRect(random() * size, i * h, 1.6, h)
    }
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.anisotropy = 4
  return texture
}

function roundedRect<T extends Path>(path: T, w: number, h: number, r: number): T {
  const [x, y] = [w / 2, h / 2]
  const k = Math.min(r, x, y)
  path.moveTo(-x + k, -y)
  path.lineTo(x - k, -y)
  path.absarc(x - k, -y + k, k, -Math.PI / 2, 0, false)
  path.lineTo(x, y - k)
  path.absarc(x - k, y - k, k, 0, Math.PI / 2, false)
  path.lineTo(-x + k, y)
  path.absarc(-x + k, y - k, k, Math.PI / 2, Math.PI, false)
  path.lineTo(-x, -y + k)
  path.absarc(-x + k, -y + k, k, Math.PI, 1.5 * Math.PI, false)
  return path
}

/** A flat board lying down (table tops, the floor), with softened edges. */
function board(w: number, h: number, r: number, thick: number, bevel: number): BufferGeometry {
  const g = new ExtrudeGeometry(roundedRect(new Shape(), w - 2 * bevel, h - 2 * bevel, r), {
    depth: thick - 2 * bevel,
    bevelEnabled: bevel > 0,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 2,
    curveSegments: r > 0.2 ? 24 : 5,
  })
  g.rotateX(-Math.PI / 2)
  g.translate(0, bevel, 0)
  return g
}

/** A flat frame on the floor: the ring that marks a delay. */
function frame(w: number, h: number, r: number, line: number): BufferGeometry {
  const shape = roundedRect(new Shape(), w + 2 * line, h + 2 * line, r + line)
  shape.holes.push(roundedRect(new Path(), w, h, r))
  const g = new ShapeGeometry(shape, 16)
  g.rotateX(-Math.PI / 2)
  return g
}

export class RoomScene {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera()
  private readonly sun = new DirectionalLight()
  private readonly sky = new HemisphereLight()
  private readonly geometries = new Map<string, BufferGeometry>()
  private readonly materials: Record<string, Material>
  private content = new Group()
  private width = 0
  private height = 0
  private distance = 1
  private bounds = { left: -1, right: 1, bottom: -1, top: 1 }

  constructor(canvas: HTMLCanvasElement, options: { evenIfSlow?: boolean } = {}) {
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      // Without a real graphics chip the browser refuses, and the plan goes back to 2D.
      failIfMajorPerformanceCaveat: !options.evenIfSlow,
    })
    const gl = this.renderer.getContext()
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const chip = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    if (!options.evenIfSlow && SOFTWARE.test(chip)) {
      this.renderer.dispose()
      throw new Error(`No graphics chip: ${chip}`)
    }
    this.renderer.toneMapping = NeutralToneMapping
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFShadowMap
    this.renderer.shadowMap.autoUpdate = false
    const environment = new PMREMGenerator(this.renderer)
    this.scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture
    environment.dispose()

    const floor = plankTexture(8, true)
    floor.repeat.set(0.55, 0.55)
    const grain = plankTexture(3, false)
    grain.repeat.set(0.8, 0.8)
    this.materials = {
      floor: new MeshStandardMaterial({ map: floor, roughness: 0.72 }),
      top: new MeshStandardMaterial({ map: grain, roughness: 0.5 }),
      wood: new MeshStandardMaterial({ roughness: 0.6 }),
      metal: new MeshStandardMaterial({ roughness: 0.42, metalness: 0.75 }),
      cloth: new MeshStandardMaterial({ roughness: 0.92 }),
      matte: new MeshStandardMaterial({ roughness: 0.85 }),
      china: new MeshStandardMaterial({ roughness: 0.22 }),
      leaf: new MeshStandardMaterial({ roughness: 0.8, flatShading: true }),
      glow: new MeshStandardMaterial({ roughness: 1, transparent: true, opacity: 0.34 }),
      flat: new MeshBasicMaterial({ toneMapped: false }),
    }
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    this.sun.shadow.radius = 5
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.02
    this.scene.add(this.sun, this.sun.target, this.sky, this.content)
  }

  private geometry(key: string, make: () => BufferGeometry): BufferGeometry {
    const known = this.geometries.get(key)
    if (known) return known
    const g = make()
    this.geometries.set(key, g)
    return g
  }

  /**
   * Puts the camera at that angle and frames exactly the room, whatever its shape: the picture's
   * proportions come from the room, and its width from the container (or more, see `roomyScale`).
   */
  view(
    room: RoomInput,
    available: { width: number; height: number },
    yaw: number,
    closer = 1,
  ): View {
    const { box } = room
    const pitch = available.width < PHONE ? PHONE_PITCH : PITCH
    const [w, d] = [box.width * M, box.height * M]
    const distance = 2.1 * Math.hypot(w, d) + 2
    const center = new Vector3((box.x + box.width / 2) * M, 0, (box.y + box.height / 2) * M)
    this.camera.position.set(
      center.x + Math.sin(yaw) * Math.cos(pitch) * distance,
      Math.sin(pitch) * distance,
      center.z + Math.cos(yaw) * Math.cos(pitch) * distance,
    )
    this.camera.lookAt(center)
    this.camera.updateMatrixWorld()
    const toCamera = this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert()
    const seen = (x: number, y: number, z: number) => {
      const p = new Vector3(x * M, z * M, y * M).applyMatrix4(toCamera)
      return { x: p.x / -p.z, y: p.y / -p.z, depth: -p.z }
    }

    const corners = [
      seen(box.x, box.y, -12),
      seen(box.x + box.width, box.y, -12),
      seen(box.x, box.y + box.height, -12),
      seen(box.x + box.width, box.y + box.height, -12),
      ...room.elements
        .filter((e) => e.type === 'wall' || e.type === 'door')
        .flatMap((e) => {
          const height = this.clearHeight(room, e, WALL)
          return this.footprint(e).map((p) => seen(p.x, p.y, height))
        }),
      // The chairs around each table and the heads of who sits there, seen from any side.
      ...room.tables.flatMap((t) =>
        this.footprint({
          ...t,
          x: t.x - AROUND,
          y: t.y - AROUND,
          width: t.width + 2 * AROUND,
          height: t.height + 2 * AROUND,
        }).map((p) => seen(p.x, p.y, topOf(t) + 48)),
      ),
    ]
    const margin = 0.012
    let left = Math.min(...corners.map((c) => c.x)) - margin
    let right = Math.max(...corners.map((c) => c.x)) + margin
    let bottom = Math.min(...corners.map((c) => c.y)) - margin
    let top = Math.max(...corners.map((c) => c.y)) + margin

    /** Where everything is with that many px per unit of the picture. */
    const at = (scale: number) => {
      const px = (p: { x: number; y: number }) => ({
        x: (p.x - left) * scale,
        y: (top - p.y) * scale,
      })
      const rects = new Map<string, Rect & { depth: number; first: number }>()
      for (const t of room.tables) {
        const height = topOf(t)
        const points = (t.shape === 'round' ? this.circle(t) : this.footprint(t)).map((p) =>
          px(seen(p.x, p.y, height)),
        )
        const x0 = Math.min(...points.map((p) => p.x))
        const y0 = Math.min(...points.map((p) => p.y))
        rects.set(t.id, {
          left: x0,
          top: y0,
          width: Math.max(...points.map((p) => p.x)) - x0,
          height: Math.max(...points.map((p) => p.y)) - y0,
          depth: seen(t.x + t.width / 2, t.y + t.height / 2, height).depth,
          first: nameWidth(t.name),
        })
      }
      return { px, rects: untangled(rects) }
    }

    // It fits the container, without going over the height of the screen nor making a zone with two
    // tables look like a close-up; then it grows if needed.
    const fitted = () =>
      Math.min(
        available.width / (right - left),
        available.height / (top - bottom),
        MAX_PX_PER_M * distance,
      )
    // A table by the edge needs room for its whole target and its name there too.
    const scale = fitted()
    const edges = [...at(scale).rects.values()].map((r) => {
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
      const [halfX, halfY] = [Math.max(r.width, r.first) / 2 + 6, Math.max(r.height, 48) / 2 + 6]
      return { left: x - halfX, right: x + halfX, top: y - halfY, bottom: y + halfY }
    })
    const [x0, y0] = [left, top]
    left += Math.min(0, ...edges.map((e) => e.left)) / scale
    right = Math.max(right, ...edges.map((e) => x0 + e.right / scale))
    top -= Math.min(0, ...edges.map((e) => e.top)) / scale
    bottom = Math.min(bottom, ...edges.map((e) => y0 - e.bottom / scale))
    this.bounds = { left, right, bottom, top }

    const start = fitted()
    const final = start * roomyScale([...at(start).rects.values()]) * closer
    this.width = Math.round(final * (right - left))
    this.height = Math.round(final * (top - bottom))
    this.distance = distance
    const { px, rects } = at(final)
    return {
      width: this.width,
      height: this.height,
      rects: new Map([...rects].map(([id, r]) => [id, { ...tappable(r), depth: r.depth }])),
      texts: new Map(
        room.elements
          .filter((e) => e.type === 'text')
          .map((e) => [e.id, px(seen(e.x + e.width / 2, e.y + e.height / 2, 0))]),
      ),
    }
  }

  private footprint(g: Pick<Table, 'x' | 'y' | 'width' | 'height' | 'rotation'>) {
    const a = (g.rotation * Math.PI) / 180
    const [cos, sin] = [Math.cos(a), Math.sin(a)]
    const [cx, cy] = [g.x + g.width / 2, g.y + g.height / 2]
    return [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([i, j]) => {
      const [x, y] = [((i as number) * g.width) / 2, ((j as number) * g.height) / 2]
      return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos }
    })
  }

  private circle(t: Table) {
    return Array.from({ length: 12 }, (_, i) => ({
      x: t.x + t.width / 2 + (Math.cos((i * Math.PI) / 6) * t.width) / 2,
      y: t.y + t.height / 2 + (Math.sin((i * Math.PI) / 6) * t.height) / 2,
    }))
  }

  /**
   * How tall something can be without hiding a table behind it from this angle: a wall between
   * the camera and a table is cut low, like in an architect's model, and the ones at the back
   * stay whole. It looks from the floor around every table to the camera and measures where that
   * passes over it.
   */
  private clearHeight(
    room: RoomInput,
    e: Pick<Element, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
    wanted: number,
  ): number {
    const eye = this.camera.position
    const a = (-e.rotation * Math.PI) / 180
    const [cos, sin] = [Math.cos(a), Math.sin(a)]
    const [cx, cy] = [e.x + e.width / 2, e.y + e.height / 2]
    const local = (x: number, y: number) => ({
      x: (x - cx) * cos - (y - cy) * sin,
      y: (x - cx) * sin + (y - cy) * cos,
    })
    const to = local(eye.x / M, eye.z / M)
    let height = wanted
    for (const t of room.tables) {
      // From the floor around the chairs: the wall in front must not cut them in half either.
      const base = 12
      const around = {
        ...t,
        x: t.x - 32,
        y: t.y - 32,
        width: t.width + 64,
        height: t.height + 64,
      }
      for (const p of this.footprint(around)) {
        const src = local(p.x, p.y)
        // Where the look enters the footprint (Liang-Barsky, from the table to the camera).
        let [t0, t1] = [0, 1]
        const [dx, dy] = [to.x - src.x, to.y - src.y]
        for (const [k, q] of [
          [-dx, src.x + e.width / 2],
          [dx, e.width / 2 - src.x],
          [-dy, src.y + e.height / 2],
          [dy, e.height / 2 - src.y],
        ] as const) {
          if (k === 0) {
            if (q < 0) t1 = -1
          } else if (k < 0) t0 = Math.max(t0, q / k)
          else t1 = Math.min(t1, q / k)
        }
        if (t0 < t1 && t0 > 0) height = Math.min(height, base + (eye.y / M - base) * t0 - 4)
      }
    }
    return Math.max(14, height)
  }

  /** Rebuilds the furniture (hundreds of pieces: a few milliseconds) and draws one frame. */
  draw(room: RoomInput, pixelRatio: number) {
    this.build(room)
    // Never more than about 5 million dots, nor a side a phone's chip cannot take.
    const ratio = Math.min(
      pixelRatio,
      2,
      Math.sqrt(5_000_000 / (this.width * this.height)),
      4096 / Math.max(this.width, this.height),
    )
    this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(this.width, this.height, false)
    const { left, right, bottom, top } = this.bounds
    // The camera goes back as the room grows: so does what it reaches to see.
    const [near, far] = [this.distance * 0.2, this.distance * 2]
    this.camera.projectionMatrix.makePerspective(
      left * near,
      right * near,
      top * near,
      bottom * near,
      near,
      far,
    )
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert()
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.render(this.scene, this.camera)
  }

  /**
   * Whether this device is too slow for 3D. Browsers without a graphics chip may still say yes and
   * draw with the processor, freezing the screen on every change: that is told by its name and, for
   * the rest, by timing a frame that is already prepared (the first one also builds the programs).
   */
  tooSlow(): boolean {
    const gl = this.renderer.getContext()
    const pixel = new Uint8Array(4)
    // Reading one dot waits until the drawing is really done.
    const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    finish()
    const start = performance.now()
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.render(this.scene, this.camera)
    finish()
    return performance.now() - start > SLOW_FRAME_MS
  }

  /** The system took the graphics chip away (a phone does it to an app in the background). */
  get lost(): boolean {
    return this.renderer.getContext().isContextLost()
  }

  private build(room: RoomInput) {
    this.scene.remove(this.content)
    this.content.traverse((o) => {
      if (o instanceof InstancedMesh) o.dispose()
    })
    this.content = new Group()
    this.scene.add(this.content)

    const css = getComputedStyle(document.documentElement)
    const token = (tone: Tone) => new Color(css.getPropertyValue(TOKEN[tone]).trim())
    const { dark, box } = room
    const tint = (light: string, night: string) => new Color(dark ? night : light)
    const colors = {
      floor: tint('#d9b98f', '#5b4636'),
      top: tint('#e7c69b', '#a57a52'),
      counter: tint('#7a4f31', '#573722'),
      stone: tint('#eef1f0', '#77807e'),
      wood: tint('#b98a5c', '#7c5839'),
      metal: tint('#4b5553', '#59615f'),
      wall: tint('#f4f3ef', '#46504f'),
      wallCap: tint('#d9dcd8', '#5d6967'),
      // Wooden figures, as in an architect's model: they only say how many people there are.
      head: tint('#dcb78c', '#a98560'),
      clothes: [tint('#f1ede4', '#a9a59c'), tint('#8d9aa3', '#5f6b74'), tint('#c9b8a3', '#857663')],
      china: tint('#ffffff', '#d8dcdb'),
      pot: tint('#b86f4b', '#83492f'),
      leaf: tint('#4d8a57', '#2f6440'),
      glass: tint('#cfe5e4', '#8fb0ae'),
    }

    this.sun.color.set(dark ? '#ffd2a0' : '#fff4e2')
    this.sun.intensity = dark ? 1.7 : 2.5
    this.sky.color.set(dark ? '#8fa8c8' : '#ffffff')
    this.sky.groundColor.set(dark ? '#20140c' : '#cdb79a')
    this.sky.intensity = dark ? 1.1 : 0.75
    this.scene.environmentIntensity = dark ? 0.4 : 0.42
    const reach = Math.hypot(box.width, box.height) * M * 0.62
    const middle = new Vector3((box.x + box.width / 2) * M, 0, (box.y + box.height / 2) * M)
    this.sun.target.position.copy(middle)
    this.sun.position.copy(middle).add(new Vector3(-reach * 0.75, reach * 2, -reach * 0.7))
    Object.assign(this.sun.shadow.camera, {
      left: -reach,
      right: reach,
      top: reach,
      bottom: -reach,
      near: 0.1,
      far: reach * 5,
    })
    this.sun.shadow.camera.updateProjectionMatrix()

    // Pieces with the same shape and material go to the graphics chip in a single order.
    const batches = new Map<
      string,
      {
        geometry: BufferGeometry
        material: string
        shadow: boolean
        list: { m: Matrix4; c: Color }[]
      }
    >()
    const put = (
      parent: Matrix4,
      key: string,
      make: () => BufferGeometry,
      material: string,
      color: Color,
      at: [number, number, number],
      {
        size = [1, 1, 1],
        turn = null,
        shadow = true,
      }: {
        size?: [number, number, number]
        turn?: Quaternion | null
        shadow?: boolean
      } = {},
    ) => {
      const id = `${key}|${material}`
      let batch = batches.get(id)
      if (!batch) {
        batch = { geometry: this.geometry(key, make), material, shadow, list: [] }
        batches.set(id, batch)
      }
      const m = new Matrix4().compose(
        new Vector3(at[0] * M, at[1] * M, at[2] * M),
        turn ?? new Quaternion(),
        new Vector3(...size),
      )
      batch.list.push({ m: m.premultiply(parent), c: color })
    }
    const cube = () => new BoxGeometry(1, 1, 1)
    const rod = () => new CylinderGeometry(0.5, 0.5, 1, 10)
    const ball = () => new SphereGeometry(0.5, 14, 10)
    const cm = (x: number, y: number, z: number): [number, number, number] => [x * M, y * M, z * M]
    const placed = (g: Pick<Table, 'x' | 'y' | 'width' | 'height' | 'rotation'>) =>
      new Matrix4().compose(
        new Vector3((g.x + g.width / 2) * M, 0, (g.y + g.height / 2) * M),
        new Quaternion().setFromAxisAngle(UP, (-g.rotation * Math.PI) / 180),
        new Vector3(1, 1, 1),
      )
    const world = new Matrix4()

    // The floor: a wooden slab the size of the plan.
    put(
      world,
      `slab-${box.width}-${box.height}`,
      () => board(box.width * M, box.height * M, 0.12, 0.12, 0.01),
      'floor',
      colors.floor,
      [box.x + box.width / 2, -12, box.y + box.height / 2],
    )

    for (const e of room.elements) {
      const here = placed(e)
      if (e.type === 'wall') {
        const h = this.clearHeight(room, e, WALL)
        put(here, 'cube', cube, 'matte', colors.wall, [0, h / 2, 0], {
          size: cm(e.width, h, e.height),
        })
        put(here, 'cube', cube, 'matte', colors.wallCap, [0, h + 0.8, 0], {
          size: cm(e.width, 1.6, e.height),
        })
      } else if (e.type === 'door') {
        const h = Math.min(205, this.clearHeight(room, e, 205))
        for (const side of [-1, 1])
          put(here, 'cube', cube, 'wood', colors.counter, [side * (e.width / 2 - 3), h / 2, 0], {
            size: cm(6, h, e.height),
          })
        // The leaf, ajar towards the room: it reads as a door also when it is cut low.
        // Almost closed if a table stands right there.
        const blocked = room.tables.some(
          (t) =>
            Math.hypot(t.x + t.width / 2 - e.x - e.width / 2, t.y + t.height / 2 - e.y) <
            e.width + 60,
        )
        const ajar = blocked ? 0.22 : 0.9
        const open = new Quaternion().setFromAxisAngle(UP, ajar)
        const leaf = e.width - 14
        // The leaf takes room in front of the door: it is cut by the tables behind that room too.
        const swing = { ...e, y: e.y - e.width, height: e.height + 2 * e.width }
        const leafHeight = Math.max(20, Math.min(h, this.clearHeight(room, swing, h)) - 4)
        put(
          here,
          'cube',
          cube,
          'wood',
          colors.wood,
          [
            -e.width / 2 + 6 + (Math.cos(ajar) * leaf) / 2,
            leafHeight / 2,
            (-Math.sin(ajar) * leaf) / 2,
          ],
          { size: cm(leaf, leafHeight, 5), turn: open },
        )
        put(here, 'cube', cube, 'matte', colors.wallCap, [0, 0.6, 0], {
          size: cm(e.width - 12, 1.2, e.height),
        })
      } else if (e.type === 'bar') {
        put(here, 'cube', cube, 'wood', colors.counter, [0, 50, 0], {
          size: cm(e.width - 8, 100, e.height - 8),
        })
        put(
          here,
          `counter-${e.width}-${e.height}`,
          () => board(e.width * M, e.height * M, 0.04, 0.05, 0.008),
          'china',
          colors.stone,
          [0, 100, 0],
        )
      } else if (e.type === 'plant') {
        const side = Math.min(e.width, e.height)
        const most = this.clearHeight(room, e, 130)
        const pot = Math.min(38, most * 0.4)
        put(
          here,
          'pot',
          () => new CylinderGeometry(0.5, 0.36, 1, 18),
          'matte',
          colors.pot,
          [0, pot / 2, 0],
          {
            size: cm(side * 0.8, pot, side * 0.8),
          },
        )
        const crown = most - pot
        for (const [dx, up, dz, k] of [
          [0, 0.62, 0, 1],
          [0.26, 0.38, 0.12, 0.72],
          [-0.24, 0.42, 0.16, 0.7],
          [0.02, 0.36, -0.27, 0.72],
        ] as const)
          put(
            here,
            'leaf',
            () => new IcosahedronGeometry(0.5, 1),
            'leaf',
            colors.leaf,
            [dx * side, pot + crown * up, dz * side],
            { size: cm(side * k, crown * 0.72 * k, side * k) },
          )
      }
    }

    for (const [index, t] of room.tables.entries()) {
      const look = room.looks[t.id]
      if (!look) continue
      const here = placed(t)
      const tone = token(look.tone)
      const top = topOf(t)
      const round = t.shape === 'round'
      const [w, d] = [t.width * M, t.height * M]
      const gap = gapAround(t, room.tables)
      // How far a chair sticks out: 34 cm with room to spare, less when the tables are close.
      const out = Math.max(15, Math.min(34, gap / 2 - 2))
      const taken = look.status !== 'free' && look.status !== 'reserved'

      // The pool of color on the floor says the state from afar; a free table's is faint.
      const spread = Math.min(26, gap / 2 - 3) * 2
      if (spread > 4) {
        const [gw, gd] = [w + spread * M, d + spread * M]
        const r = round ? Math.min(gw, gd) / 2 : 0.16
        if (taken || look.status === 'reserved')
          put(
            here,
            `glow-${gw.toFixed(2)}-${gd.toFixed(2)}-${round}`,
            () => new ShapeGeometry(roundedRect(new Shape(), gw, gd, r), 16).rotateX(-Math.PI / 2),
            'glow',
            tone,
            [0, 0.6, 0],
            { shadow: false },
          )
        if (look.ring)
          put(
            here,
            `ring-${gw.toFixed(2)}-${gd.toFixed(2)}-${round}`,
            () => frame(gw - 0.05, gd - 0.05, Math.max(0.02, r - 0.025), 0.05),
            'flat',
            token(look.ring),
            [0, 1.1, 0],
            { shadow: false },
          )
      }

      put(
        here,
        `top-${t.width}-${t.height}-${round}`,
        () => board(w, d, round ? Math.min(w, d) / 2 : 0.05, 0.036, 0.008),
        'top',
        colors.top,
        [0, top - 3.6, 0],
      )
      if (t.shape === 'rectangular' && Math.max(t.width, t.height) >= 120)
        for (const i of [-1, 1])
          for (const j of [-1, 1])
            put(
              here,
              'cube',
              cube,
              'metal',
              colors.metal,
              [i * (t.width / 2 - 9), (top - 4) / 2, j * (t.height / 2 - 9)],
              { size: cm(5, top - 4, 5) },
            )
      else {
        put(here, 'rod', rod, 'metal', colors.metal, [0, (top - 4) / 2, 0], {
          size: cm(7, top - 4, 7),
        })
        put(here, 'rod', rod, 'metal', colors.metal, [0, 1.5, 0], {
          size: cm(Math.min(46, t.width * 0.55), 3, Math.min(46, t.height * 0.55)),
        })
      }

      const seated = look.guests ?? 0
      const seats = seatsOf(t, out - 20)
      const people = seatsOf(t, Math.max(out - 20, 9))
      // People sit facing each other first, as they do.
      const order = seats
        .map((_, i) => i)
        .sort((a, b) => (a % Math.ceil(t.capacity / 2)) - (b % Math.ceil(t.capacity / 2)))
      const occupied = new Set(order.slice(0, seated))
      seats.forEach((s, i) => {
        const turn = new Quaternion().setFromAxisAngle(UP, Math.atan2(s.outX, s.outY))
        const chair = here
          .clone()
          .multiply(
            new Matrix4().compose(new Vector3(s.x * M, 0, s.y * M), turn, new Vector3(1, 1, 1)),
          )
        const high = t.shape === 'bar'
        const seat = high ? 72 : 45
        if (high) {
          put(chair, 'rod', rod, 'metal', colors.metal, [0, seat / 2, 0], { size: cm(5, seat, 5) })
          put(chair, 'rod', rod, 'metal', colors.metal, [0, 1.2, 0], {
            size: cm(s.width * 0.9, 2.4, s.width * 0.9),
          })
          put(chair, 'rod', rod, 'cloth', tone, [0, seat, 0], {
            size: cm(s.width * 0.9, 6, s.width * 0.9),
          })
        } else {
          for (const lx of [-1, 1])
            for (const lz of [-1, 1])
              put(
                chair,
                'rod',
                rod,
                'wood',
                colors.wood,
                [lx * (s.width / 2 - 3), seat / 2, lz * 15],
                {
                  size: cm(3.2, seat, 3.2),
                },
              )
          put(
            chair,
            'cushion',
            () => board(0.4, 0.38, 0.07, 0.06, 0.02),
            'cloth',
            tone,
            [0, seat - 2, 0],
            { size: [s.width / 40, 1, 1] },
          )
          const lean = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.12)
          put(
            chair,
            'back',
            () => {
              const g = board(0.4, 0.3, 0.09, 0.045, 0.018)
              g.rotateX(Math.PI / 2)
              return g
            },
            'cloth',
            tone,
            [0, seat + 24, 16],
            { size: [s.width / 40, 1, 1], turn: lean },
          )
        }
        if (occupied.has(i)) {
          const p = people[i] as (typeof people)[number]
          // Tables 40 cm apart leave no room for two backs: the figures get slimmer.
          const slim = gap < 60 ? 0.82 : 1
          const person = here
            .clone()
            .multiply(
              new Matrix4().compose(
                new Vector3(p.x * M, 0, p.y * M),
                turn,
                new Vector3(slim, slim, slim),
              ),
            )
          put(
            person,
            'body',
            () => new CapsuleGeometry(0.5, 0.9, 4, 12),
            'cloth',
            colors.clothes[(i + index) % colors.clothes.length] as Color,
            [0, seat + 26, 2],
            { size: cm(32, 27, 21) },
          )
          put(person, 'ball', ball, 'matte', colors.head, [0, seat + 62, -1], {
            size: cm(19, 23, 20),
          })
        }
        // What is on the table tells the moment: glasses while waiting, plates once served.
        const reachIn = Math.min(17, (Math.min(t.width, t.height) / 2) * 0.42)
        const inner = seatsOf(t, -reachIn)[i] as (typeof seats)[number]
        const dirty = look.status === 'dirty'
        const waiting = ['taking', 'in_kitchen', 'ready'].includes(look.status)
        const eating = look.status === 'served' || look.status === 'check'
        if ((occupied.has(i) && eating) || (dirty && i % 3 !== 1))
          put(
            here,
            'plate',
            () => new CylinderGeometry(0.5, 0.36, 1, 22),
            'china',
            colors.china,
            [inner.x + (dirty ? 3 : 0), top + 1, inner.y + (dirty ? i * 2 - 3 : 0)],
            { size: cm(20, 2, 20) },
          )
        if ((occupied.has(i) && (waiting || eating)) || (dirty && i % 2 === 0))
          put(
            here,
            'glass',
            () => new CylinderGeometry(0.5, 0.4, 1, 14),
            'china',
            colors.glass,
            [inner.x + inner.outY * 15 + 2, top + 5, inner.y + inner.outX * 15],
            { size: cm(6, 10, 6) },
          )
      })
    }

    // Merged tables: a board of their color bridges the gap between them.
    for (const [a, b] of room.joins) {
      const [src, to] = [a, b].map((id) => room.tables.find((t) => t.id === id)) as [Table, Table]
      if (!src || !to) continue
      const [x0, y0] = [src.x + src.width / 2, src.y + src.height / 2]
      const [x1, y1] = [to.x + to.width / 2, to.y + to.height / 2]
      const length = Math.hypot(x1 - x0, y1 - y0)
      const angle = new Quaternion().setFromAxisAngle(UP, -Math.atan2(y1 - y0, x1 - x0))
      const wide = stripHalf(src, to) * 2
      put(
        world,
        'cube',
        cube,
        'cloth',
        token(room.looks[a]?.tone ?? 'neutral'),
        [(x0 + x1) / 2, TABLE_TOP - 3, (y0 + y1) / 2],
        { size: cm(length, 3.2, wide), turn: angle },
      )
    }

    for (const { geometry, material, shadow, list } of batches.values()) {
      const mesh = new InstancedMesh(geometry, this.materials[material], list.length)
      list.forEach(({ m, c }, i) => {
        mesh.setMatrixAt(i, m)
        mesh.setColorAt(i, c)
      })
      mesh.castShadow = shadow
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      this.content.add(mesh)
    }
  }

  dispose() {
    this.content.traverse((o) => {
      if (o instanceof InstancedMesh) o.dispose()
    })
    for (const g of this.geometries.values()) g.dispose()
    for (const m of Object.values(this.materials)) {
      if (m instanceof MeshStandardMaterial) m.map?.dispose()
      m.dispose()
    }
    this.scene.environment?.dispose()
    this.sun.shadow.map?.dispose()
    this.renderer.dispose()
    // A browser keeps few drawing contexts at once: this one is given back now, not when it can.
    if (!this.lost) this.renderer.forceContextLoss()
  }
}
