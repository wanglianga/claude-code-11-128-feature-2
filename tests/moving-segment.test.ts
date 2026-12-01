import { describe, expect, it } from 'vitest'
import type { Obstacle, SegmentEntity, Table } from '../src/physics/types'
import type { Vec2 } from '../src/physics/geometry'
import {
  advanceBy,
  createEngine,
  createInitialState,
  findNextContact,
  sameContactSequence,
  validateEntity,
} from '../src/physics/engine'
import { buildIndex } from '../src/physics/space'
import { startShot, stepSession, makeSave, restoreSession } from '../src/physics/shot'
import {
  createSeedLevels,
  PADDLE_ONCOMING_ID,
  PADDLE_SHUTTLE_ID,
} from '../src/levels/levels'
import { segmentAtTime, segmentVelocityAt, validateMotion } from '../src/physics/motion'

function table(obstacles: Obstacle[], exit = { x: 900, y: 550, r: 20 }, w = 960, h = 600): Table {
  return { width: w, height: h, obstacles, exit: { center: { x: exit.x, y: exit.y }, radius: exit.r } }
}

function verticalPaddle(
  id: string,
  x: number,
  y0 = 299,
  y1 = 301,
  frames: Array<[number, number]>,
): Obstacle {
  const keyframes = frames.map(([time, ax]) => ({
    time,
    a: { x: ax, y: y0 },
    b: { x: ax, y: y1 },
  }))
  return { id, kind: 'segment', name: id, a: { x, y: y0 }, b: { x, y: y1 }, motion: { keyframes } }
}

function run(t: Table, pos: Vec2, vel: Vec2, total = 3, tick = 1 / 240, broad: 'scan' | 'bvh' = 'scan') {
  const state = createInitialState(pos, vel)
  const engine = createEngine(t, state, { broadPhase: broad })
  let guard = 0
  while (state.time < total && state.status === 'flying' && guard < 100000) {
    advanceBy(engine, Math.min(tick, total - state.time))
    guard += 1
  }
  return { state, engine }
}

describe('moving paddle — reference frame solve', () => {
  it('oncoming paddle: contact at t=1, outgoing world velocity -8 (spec example, translated into the table)', () => {
    // The spec's worked numbers verbatim, translated by (+40,+300) so nothing
    // lies on a boundary wall: ball (40,300) v=4; paddle (46,299)-(46,301)
    // moving left at w=-2 for longer than 1s. Contact t=1 on x=44, v' = -8.
    const t = table([
      verticalPaddle('p', 46, 299, 301, [
        [0, 46],
        [2, 42],
      ]),
    ])
    const { state } = run(t, { x: 40, y: 300 }, { x: 4, y: 0 }, 1.5)
    const c = state.contacts.find((x) => x.entityId === 'p')!
    expect(c).toBeTruthy()
    expect(c.time).toBeCloseTo(1, 9)
    expect(c.point.x).toBeCloseTo(44, 9)
    // v' = v - 2((v-w)·n)n = 4 - 2*(6) = -8.
    expect(c.outgoing.x).toBeCloseTo(-8, 9)
    expect(c.outgoing.y).toBeCloseTo(0, 9)
  })

  it('finite-length filter rejects the infinite-line root when the ray misses the segment span', () => {
    const t = table([
      verticalPaddle('p', 16, 299, 301, [
        [0, 16],
        [2, 12],
      ]),
    ])
    const { state } = run(t, { x: 10, y: 350 }, { x: 4, y: 0 }, 1.5)
    expect(state.contacts.filter((c) => c.entityId === 'p').length).toBe(0)
  })

  it('receding paddle: only a genuine relative entry reflects; v=4, w=+2 -> v-2(2)=0', () => {
    const t = table([
      verticalPaddle('p', 16, 299, 301, [
        [0, 16],
        [5, 26],
      ]),
    ])
    const { state } = run(t, { x: 10, y: 300 }, { x: 4, y: 0 }, 4)
    const c = state.contacts.find((x) => x.entityId === 'p')!
    expect(c.time).toBeCloseTo(3, 9)
    expect(c.outgoing.x).toBeCloseTo(0, 9)
  })

  it('a paddle outrunning the marble produces no reflection (relative motion never enters)', () => {
    const t = table([
      verticalPaddle('p', 16, 299, 301, [
        [0, 16],
        [1, 60],
      ]),
    ])
    const { state } = run(t, { x: 10, y: 300 }, { x: 4, y: 0 }, 1)
    expect(state.contacts.filter((c) => c.entityId === 'p').length).toBe(0)
  })
})

describe('moving paddle — keyframes and intervals', () => {
  it('is stationary before the first keyframe and after the last', () => {
    const seg = verticalPaddle('p', 16, 299, 301, [
      [1, 16],
      [2, 30],
    ]) as SegmentEntity
    expect(segmentAtTime(seg, 0).a.x).toBe(16)
    expect(segmentVelocityAt(seg, 0).x).toBe(0)
    expect(segmentAtTime(seg, 3).a.x).toBe(30)
    expect(segmentVelocityAt(seg, 3).x).toBe(0)
    expect(segmentAtTime(seg, 1.5).a.x).toBe(23)
    expect(segmentVelocityAt(seg, 1.5).x).toBe(14)
  })

  it('contact exactly on a keyframe uses the RIGHT-hand interval velocity', () => {
    // [0,1] w=-2; [1,2] w=+2. Ball v=4 from x=10 reaches paddle line x=14 at t=1.
    const t = table([
      verticalPaddle('p', 16, 299, 301, [
        [0, 16],
        [1, 14],
        [2, 16],
      ]),
    ])
    const { state } = run(t, { x: 10, y: 300 }, { x: 4, y: 0 }, 1.5)
    const c = state.contacts.find((x) => x.entityId === 'p')!
    expect(c.time).toBeCloseTo(1, 9)
    // Right-side w=+2: vr = 4-2 = 2 -> v' = 4 - 2*2 = 0.
    expect(c.outgoing.x).toBeCloseTo(0, 9)
  })

  it('roots past an interval end are discarded; contact lands in a later interval', () => {
    const kfs = [
      [0, 16],
      [0.5, 26],
      [1, 16],
      [1.5, 26],
      [2, 16],
    ] as Array<[number, number]>
    const t = table([verticalPaddle('p', 16, 299, 301, kfs)])
    const { state } = run(t, { x: 10, y: 300 }, { x: 4, y: 0 }, 2)
    const c = state.contacts.find((x) => x.entityId === 'p')!
    // First interval recedes faster than the ball (no entry); the engine
    // walks the intervals and finds the first legal root.
    expect(c.time).toBeGreaterThan(0.5)
    // Position continuity: ball and paddle coincide at the contact instant.
    const seg = t.obstacles[0] as SegmentEntity
    const paddleX = segmentAtTime(seg, c.time).a.x
    expect(c.point.x).toBeCloseTo(paddleX, 7)
  })

  it('far shuttling paddle turns many times while the near slow paddle is hit first', () => {
    const t = table([
      verticalPaddle('slow', 16, 299, 301, [
        [0, 16],
        [5, 6],
      ]),
      verticalPaddle(
        'far',
        60,
        299,
        301,
        [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2].map((time, i) => [time, i % 2 === 0 ? 60 : 70]),
      ),
    ])
    const { state } = run(t, { x: 10, y: 300 }, { x: 4, y: 0 }, 2)
    expect(state.contacts[0].entityId).toBe('slow')
    // Closing speed 6 over a gap of 6 -> t=1.
    expect(state.contacts[0].time).toBeCloseTo(1, 9)
  })
})

describe('moving paddle — determinism and persistence', () => {
  it('coarse big-step advance and fine single-step advance give the same result', () => {
    const t = table([
      verticalPaddle('p', 300, 250, 350, [
        [0, 300],
        [1, 200],
        [2, 320],
        [3, 220],
      ]),
    ])
    const big = run(t, { x: 60, y: 300 }, { x: 320, y: 0 }, 2, 0.5)
    const fine = run(t, { x: 60, y: 300 }, { x: 320, y: 0 }, 2, 1 / 480)
    expect(big.state.contacts.length).toBe(fine.state.contacts.length)
    expect(sameContactSequence(big.state, fine.state)).toBe(true)
    expect(Math.abs(big.state.pos.x - fine.state.pos.x)).toBeLessThan(1e-8)
  })

  it('both broad phases report the same earliest contact', () => {
    const t = table([
      verticalPaddle('p', 300, 250, 350, [
        [0, 300],
        [0.4, 240],
        [0.8, 320],
        [1.2, 260],
      ]),
    ])
    const a = createInitialState({ x: 60, y: 300 }, { x: 300, y: 0 })
    const scan = findNextContact(t, a, buildIndex(t, 'scan'))
    const b = createInitialState({ x: 60, y: 300 }, { x: 300, y: 0 })
    const grid = findNextContact(t, b, buildIndex(t, 'bvh'))
    expect(scan.next?.entity.id).toBe(grid.next?.entity.id)
    expect(scan.next?.hit.t).toBeCloseTo(grid.next!.hit.t, 12)
  })

  it('save after a moving-paddle contact and restore continues on the identical path', () => {
    const level = createSeedLevels().find((l) => l.id === PADDLE_ONCOMING_ID)!
    const session = startShot({ level }).session!
    let guard = 0
    while (session.engine.state.contacts.length < 1 && guard < 5000) {
      stepSession(session)
      guard += 1
    }
    expect(session.engine.state.contacts[0].entityId).toBe('oncoming-paddle')
    for (let i = 0; i < 5; i += 1) stepSession(session)
    const save = makeSave(session, 'paddle-mid', 7)
    const restored = restoreSession(save, 'paused')
    const finish = (s: typeof session) => {
      let g = 0
      while (s.phase !== 'won' && s.phase !== 'undetermined' && g < 10000) {
        stepSession(s)
        g += 1
      }
    }
    finish(session)
    finish(restored)
    expect(session.engine.state.status).toBe('won')
    expect(restored.engine.state.status).toBe('won')
    expect(sameContactSequence(session.engine.state, restored.engine.state)).toBe(true)
  })

  it('a frozen shot ignores a track edited after launch; a new shot adopts it', () => {
    const level = createSeedLevels().find((l) => l.id === PADDLE_ONCOMING_ID)!
    const first = startShot({ level }).session!
    let g = 0
    while (first.phase !== 'won' && first.phase !== 'undetermined' && g < 10000) {
      stepSession(first)
      g += 1
    }
    expect(first.engine.state.status).toBe('won')
    const frozenOutgoing = first.engine.state.contacts[0].outgoing.x
    // Mutate the live track; the frozen snapshot must keep the original.
    const seg = level.table.obstacles[0] as SegmentEntity
    seg.motion!.keyframes[1] = { ...seg.motion!.keyframes[1], a: { x: 120, y: 240 }, b: { x: 120, y: 360 } }
    expect(first.table.obstacles[0]).not.toBe(level.table.obstacles[0])
    const second = startShot({ level }).session!
    while (second.phase !== 'won' && second.phase !== 'undetermined' && g < 20000) {
      stepSession(second)
      g += 1
    }
    expect(second.engine.state.contacts[0].outgoing.x).not.toBeCloseTo(frozenOutgoing, 6)
  })
})

describe('moving paddle — validation', () => {
  it('rejects non-increasing times, rotated keyframes and a mismatched first pose', () => {
    const badTime = verticalPaddle('p', 16, 299, 301, [
      [1, 16],
      [1, 20],
    ]) as SegmentEntity
    expect(validateMotion(badTime)).toContain('严格递增')
    expect(validateEntity(badTime)).toContain('严格递增')

    const rotated: Obstacle = {
      id: 'r',
      kind: 'segment',
      a: { x: 16, y: 299 },
      b: { x: 16, y: 301 },
      motion: {
        keyframes: [
          { time: 0, a: { x: 16, y: 299 }, b: { x: 16, y: 301 } },
          { time: 1, a: { x: 30, y: 299 }, b: { x: 31, y: 302 } },
        ],
      },
    }
    expect(validateMotion(rotated as SegmentEntity)).toContain('朝向')

    const wrongFirst = verticalPaddle('p', 16, 299, 301, [
      [0, 18],
      [1, 20],
    ]) as SegmentEntity
    expect(validateMotion(wrongFirst)).toContain('首个关键时刻')
  })

  it('accepts a well-formed track and treats a static segment as valid', () => {
    const ok = verticalPaddle('p', 16, 299, 301, [
      [0, 16],
      [1, 20],
    ]) as SegmentEntity
    expect(validateMotion(ok)).toBeNull()
    expect(validateEntity(ok)).toBeNull()
  })
})

describe('moving paddle — undetermined cases reuse the parent rules', () => {
  it('an endpoint strike on a moving paddle is undetermined, not reflected', () => {
    const t = table([
      {
        id: 'p',
        kind: 'segment',
        name: 'p',
        a: { x: 200, y: 250 },
        b: { x: 200, y: 350 },
        motion: {
          keyframes: [
            { time: 0, a: { x: 200, y: 250 }, b: { x: 200, y: 350 } },
            { time: 2, a: { x: 160, y: 250 }, b: { x: 160, y: 350 } },
          ],
        },
      },
    ])
    // Aimed at the moving top endpoint (y=250 translates with the paddle).
    const { state } = run(t, { x: 60, y: 250 }, { x: 300, y: 0 }, 1)
    expect(state.status).toBe('undetermined')
    expect(state.contacts.length).toBe(0)
  })

  it('two moving paddles touched within the same instant stay undetermined', () => {
    // Two co-moving vertical paddles 1e-7 apart: at v=300 the contact-time
    // gap (~3.3e-10 s) is inside the 1e-9 simultaneity tolerance.
    const mk = (id: string, x: number): Obstacle => ({
      id,
      kind: 'segment',
      name: id,
      a: { x, y: 200 },
      b: { x, y: 280 },
      motion: {
        keyframes: [
          { time: 0, a: { x, y: 200 }, b: { x, y: 280 } },
          { time: 2, a: { x: x - 40, y: 200 }, b: { x: x - 40, y: 280 } },
        ],
      },
    })
    const t = table([mk('a', 300), mk('b', 300.0000001)])
    const { state } = run(t, { x: 60, y: 240 }, { x: 300, y: 0 }, 1)
    expect(state.status).toBe('undetermined')
    expect((state.undetermined?.candidates.length ?? 0)).toBeGreaterThanOrEqual(2)
  })
})

describe('moving paddle — seed levels', () => {
  it('both paddle seed levels reach the exit through exactly one paddle bounce', () => {
    const levels = createSeedLevels()
    for (const id of [PADDLE_ONCOMING_ID, PADDLE_SHUTTLE_ID]) {
      const level = levels.find((l) => l.id === id)!
      const session = startShot({ level }).session!
      let guard = 0
      while (session.phase !== 'won' && session.phase !== 'undetermined' && guard < 20000) {
        stepSession(session)
        guard += 1
      }
      const bounces = session.engine.state.contacts.filter((c) => !c.success)
      expect(session.phase).toBe('won')
      expect(bounces.length).toBe(1)
    }
  })

  it('oncoming seed level reproduces the sped-up reflection numbers', () => {
    const level = createSeedLevels().find((l) => l.id === PADDLE_ONCOMING_ID)!
    const session = startShot({ level }).session!
    let guard = 0
    while (session.engine.state.contacts.length < 1 && guard < 5000) {
      stepSession(session)
      guard += 1
    }
    const c = session.engine.state.contacts[0]
    expect(c.time).toBeCloseTo(0.8, 6)
    expect(c.point.x).toBeCloseTo(280, 6)
    expect(c.outgoing.x).toBeCloseTo(-400, 6)
  })
})
