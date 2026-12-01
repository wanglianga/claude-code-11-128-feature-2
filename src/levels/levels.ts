import type { Level, Table, EmitterSettings, Obstacle } from '../physics/types'
import { cloneTable, cloneEmitter } from '../physics/types'

/**
 * Seed levels.
 *
 * Coordinates: x right, y down (canvas convention); physics time in seconds;
 * speed in desk-units per second; the marble is a radius-less point; the exit
 * is the absorbing disc. Both required levels use integer geometry and
 * non-degenerate launch angles, so restart/restore reproduces the exact same
 * bounce order.
 */

/** 1) Direct shot: a clear corridor from the left edge to the exit. */
const directTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 820, y: 300 }, radius: 34 },
  obstacles: [
    { id: 'd-shield-top', kind: 'segment', name: '上方挡板', a: { x: 300, y: 140 }, b: { x: 620, y: 140 } },
    { id: 'd-shield-bottom', kind: 'segment', name: '下方挡板', a: { x: 300, y: 460 }, b: { x: 620, y: 460 } },
    { id: 'd-marker', kind: 'disc', name: '装饰圆盘', center: { x: 660, y: 210 }, radius: 26 },
  ],
}

const directEmitter: EmitterSettings = {
  x: 90,
  y: 300,
  angleDeg: 0,
  speed: 600,
}

/**
 * 2) Bank shot. The launch from the left goes down-right at 45°, hits the
 * floor at (570,600), reflects to up-right at 45°, and reaches the exit at
 * (780,390). A vertical shield at x=500 blocks any straight line to the
 * exit, so the player genuinely must bounce.
 */
const bankTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 780, y: 390 }, radius: 30 },
  obstacles: [
    { id: 'b-shield', kind: 'segment', name: '出口护盾', a: { x: 500, y: 0 }, b: { x: 500, y: 300 } },
    { id: 'b-guide', kind: 'disc', name: '装饰圆盘', center: { x: 300, y: 430 }, radius: 22 },
  ],
}

const bankEmitter: EmitterSettings = {
  x: 90,
  y: 120,
  angleDeg: 45,
  speed: 700,
}

/** Distance from point to a path segment, used to keep dense decorations off the route. */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax
  const aby = by - ay
  const len2 = abx * abx + aby * aby
  let t = len2 === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t))
}

/** 3) Dense table: the bank route plus many discs that are off the route. */
function denseTable(): Table {
  const base = cloneTable(bankTable)
  const paths: Array<[number, number, number, number]> = [
    [90, 120, 570, 600],
    [570, 600, 780, 390],
    [500, 0, 500, 300],
  ]
  const extra: Obstacle[] = []
  for (let i = 0; i < 7; i += 1) {
    for (let j = 0; j < 5; j += 1) {
      const x = 140 + i * 110
      const y = 80 + j * 100
      const r = 14
      if (Math.hypot(x - 780, y - 390) < r + 40) continue
      if (Math.hypot(x - 90, y - 120) < r + 30) continue
      if (paths.some(([ax, ay, bx, by]) => segDist(x, y, ax, ay, bx, by) < r + 36)) continue
      extra.push({ id: `den-${i}-${j}`, kind: 'disc', name: '密集圆盘', center: { x, y }, radius: r })
    }
  }
  base.obstacles.push(...extra)
  return base
}

export const DIRECT_LEVEL_ID = 'level-direct'
export const BANK_LEVEL_ID = 'level-bank'
export const DENSE_LEVEL_ID = 'level-dense'
export const EMPTY_LEVEL_ID = 'level-empty'
export const PADDLE_ONCOMING_ID = 'level-paddle-oncoming'
export const PADDLE_SHUTTLE_ID = 'level-paddle-shuttle'

/**
 * 4) Oncoming translating paddle (the spec's worked example, table-scaled).
 *
 * Marble (120,300) -> right at 200. Vertical paddle rests at x=360 then
 * translates LEFT at w = -100 for 1.2 s. Relative speed v-w = 300 closes the
 * 240-unit gap, so contact is at t = 0.8 s on x = 280 and the world-frame
 * outgoing velocity is 200 - 2*300 = -400 (the ball speeds up, as the task
 * requires). It then reaches the exit placed on the left.
 */
const oncomingTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 40, y: 300 }, radius: 24 },
  obstacles: [
    {
      id: 'oncoming-paddle',
      kind: 'segment',
      name: '迎向平移挡板',
      a: { x: 360, y: 240 },
      b: { x: 360, y: 360 },
      motion: {
        keyframes: [
          { time: 0, a: { x: 360, y: 240 }, b: { x: 360, y: 360 } },
          { time: 1.2, a: { x: 240, y: 240 }, b: { x: 240, y: 360 } },
        ],
      },
    },
  ],
}

const oncomingEmitter: EmitterSettings = { x: 120, y: 300, angleDeg: 0, speed: 200 }

/**
 * 5) A far, frequently shuttling paddle turns many times while a nearby slow
 * paddle reaches the marble first. The solver enumerates every motion
 * interval (candidate roots) yet must keep the earliest legal contact — the
 * slow near paddle — instead of stalling at the far paddle's turns.
 */
const shuttleTable: Table = (() => {
  const farKeyframes = [
    { time: 0.0, x: 720 },
    { time: 0.3, x: 800 },
    { time: 0.6, x: 720 },
    { time: 0.9, x: 800 },
    { time: 1.2, x: 720 },
    { time: 1.5, x: 800 },
    { time: 1.8, x: 720 },
  ].map((k) => ({
    time: k.time,
    a: { x: k.x, y: 250 },
    b: { x: k.x, y: 350 },
  }))
  return {
    width: 960,
    height: 600,
    exit: { center: { x: 40, y: 300 }, radius: 24 },
    obstacles: [
      {
        id: 'near-slow-paddle',
        kind: 'segment',
        name: '近处慢挡板',
        a: { x: 300, y: 250 },
        b: { x: 300, y: 350 },
        motion: {
          keyframes: [
            { time: 0, a: { x: 300, y: 250 }, b: { x: 300, y: 350 } },
            { time: 2, a: { x: 220, y: 250 }, b: { x: 220, y: 350 } },
          ],
        },
      },
      {
        id: 'far-shuttle-paddle',
        kind: 'segment',
        name: '远处往返挡板',
        a: { x: 720, y: 250 },
        b: { x: 720, y: 350 },
        motion: { keyframes: farKeyframes },
      },
    ],
  }
})()

const shuttleEmitter: EmitterSettings = { x: 80, y: 300, angleDeg: 0, speed: 240 }

export function createSeedLevels(): Level[] {
  return [
    {
      id: DIRECT_LEVEL_ID,
      name: '直接到达',
      version: 1,
      tag: 'direct',
      description:
        '一条从左侧发射点直达出口的走廊。直接试射、观察接触日志即可完成；用于验证匀速直线运动与出口吸收。',
      table: cloneTable(directTable),
      emitter: cloneEmitter(directEmitter),
    },
    {
      id: BANK_LEVEL_ID,
      name: '反弹到达',
      version: 1,
      tag: 'bank',
      description:
        '出口被竖直护盾遮住，直线无法到达。默认以 45° 向右下发射，弹珠先撞上桌面底部 (570,600)，镜面反射后沿右上 45° 方向进入出口。',
      table: cloneTable(bankTable),
      emitter: cloneEmitter(bankEmitter),
    },
    {
      id: DENSE_LEVEL_ID,
      name: '密集圆盘',
      version: 1,
      tag: 'dense',
      description:
        '在反弹关卡上叠加大批不挡路的圆盘。同一发球分别用“逐个扫描”和“空间哈希”运行，对比精确求交次数。',
      table: denseTable(),
      emitter: cloneEmitter(bankEmitter),
    },
    {
      id: PADDLE_ONCOMING_ID,
      name: '迎向平移挡板',
      version: 1,
      tag: 'paddle',
      description:
        '挡板迎着弹珠匀速平移：在挡板参考系用相对速度 v−w 求交，反射后世界速度 v−2((v−w)·n)n，弹珠被加速反弹。t=0.8s 在 x=280 碰撞，出射速度由 +200 变为 −400，随后进入左侧出口。',
      table: cloneTable(oncomingTable),
      emitter: cloneEmitter(oncomingEmitter),
    },
    {
      id: PADDLE_SHUTTLE_ID,
      name: '往返平移挡板',
      version: 1,
      tag: 'paddle',
      description:
        '远处挡板频繁往返（多个关键时刻），近处慢挡板先碰到球。求解枚举本次查询覆盖的全部运动段并挑选最早合法交点，不会为远处挡板的转向停下来。',
      table: cloneTable(shuttleTable),
      emitter: cloneEmitter(shuttleEmitter),
    },
  ]
}

/** Starter template for "add level": a small bank-style layout without the seed's name. */
export function uniqueLevelTemplate(_levels: Level[]): Level {
  const base = cloneTable(bankTable)
  return {
    id: 'level-template',
    name: '新关卡',
    version: 1,
    tag: 'bank',
    description: '从反弹模板开始：编辑机关后重新试射。',
    table: base,
    emitter: cloneEmitter(bankEmitter),
  }
}

/** A blank level for free editing. */
export function createEmptyLevel(): Level {
  return {
    id: EMPTY_LEVEL_ID,
    name: '空白关卡',
    version: 1,
    tag: 'direct',
    description: '空白桌面：拖动弧线或圆盘布置机关，再设置发射点试射。',
    table: {
      width: 960,
      height: 600,
      exit: { center: { x: 780, y: 300 }, radius: 34 },
      obstacles: [],
    },
    emitter: { x: 100, y: 300, angleDeg: 0, speed: 600 },
  }
}

export interface LevelSolution {
  levelId: string
  position: { x: number; y: number }
  angleDeg: number
  speed: number
  expectedBounces: number
  expectedExit: boolean
}

/** Reference launches verified in unit tests. */
export const REFERENCE_SOLUTIONS: LevelSolution[] = [
  {
    levelId: DIRECT_LEVEL_ID,
    position: { x: 90, y: 300 },
    angleDeg: 0,
    speed: 600,
    expectedBounces: 0,
    expectedExit: true,
  },
  {
    levelId: BANK_LEVEL_ID,
    position: { x: 90, y: 120 },
    angleDeg: 45,
    speed: 700,
    expectedBounces: 1,
    expectedExit: true,
  },
  {
    levelId: PADDLE_ONCOMING_ID,
    position: { x: 120, y: 300 },
    angleDeg: 0,
    speed: 200,
    expectedBounces: 1,
    expectedExit: true,
  },
  {
    levelId: PADDLE_SHUTTLE_ID,
    position: { x: 80, y: 300 },
    angleDeg: 0,
    speed: 240,
    expectedBounces: 1,
    expectedExit: true,
  },
]
