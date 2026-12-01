import type {
  AnyEntity,
  BroadPhase,
  ContactRecord,
  DiscEntity,
  EngineOptions,
  SegmentEntity,
  SimState,
  SolverStats,
  Table,
  UndeterminedCandidate,
  UndeterminedInfo,
} from './types'
import {
  CONTACT_TIME_TOLERANCE,
  GEOMETRY_EPS,
  ZERO_TIME_EPS,
  allEntities,
} from './types'
import type { BroadPhaseIndex } from './space'
import { buildIndex } from './space'
import type { Vec2 } from './geometry'
import { distanceSq, length, sub } from './geometry'
import type { RayHit, MovingRayHit } from './intersect'
import { isSegmentEntity } from './types'
import { insideEntity, rayDisc, rayMovingSegment, raySegment, reflect, reflectMoving } from './intersect'
import { hasMotion, intervalsOver, segmentAtTime, validateMotion } from './motion'

export interface Engine {
  table: Table
  readonly options: EngineOptions
  index: BroadPhaseIndex
  state: SimState
  /** Rebuild the spatial index after the table's geometry changed. */
  rebuildIndex(): void
  /** Swap the geometry wholesale and rebuild index bounds (drag/edit safe). */
  replaceTable(nextTable: Table): void
}

export function createEngine(
  table: Table,
  state: SimState,
  options: Partial<EngineOptions> = {},
): Engine {
  const merged: EngineOptions = {
    broadPhase: options.broadPhase ?? 'bvh',
    tickSeconds: options.tickSeconds ?? 1 / 240,
    maxContactsPerTick: options.maxContactsPerTick ?? 1024,
  }
  const engine: Engine = {
    table,
    options: merged,
    index: buildIndex(table, merged.broadPhase),
    state,
    rebuildIndex() {
      engine.index = buildIndex(engine.table, engine.options.broadPhase)
    },
    replaceTable(nextTable: Table) {
      engine.table = nextTable
      engine.index = buildIndex(engine.table, engine.options.broadPhase)
    },
  }
  return engine
}

export function createInitialState(position: Vec2, velocity: Vec2): SimState {
  return {
    time: 0,
    pos: { x: position.x, y: position.y },
    vel: { x: velocity.x, y: velocity.y },
    status: 'flying',
    contacts: [],
    nextContactIndex: 0,
    undetermined: null,
    stats: { exactTests: 0, broadPhaseCandidates: 0, events: 0 },
    skipEntityId: null,
    skipAtTime: -Infinity,
    skipWindow: ZERO_TIME_EPS,
    startedInExit: false,
    limitReason: null,
  }
}

interface HitCandidate {
  entity: AnyEntity
  hit: RayHit
  /** True for an excluded zero-time re-contact of the just-hit surface. */
  recontact: boolean
}

export interface NextContactResult {
  next: HitCandidate | null
  undetermined: UndeterminedInfo | null
  exactTests: number
  candidates: number
}

/**
 * Exact next-contact query. Every entity that the broad phase considers
 * possible is tested with an analytic ray/surface solve, so a fast marble can
 * never cross a thin barrier between two sampled positions. The earliest
 * contact wins unless several surfaces are touched within CONTACT_TIME_TOLERANCE,
 * in which case the query returns "undetermined" instead of picking an order.
 *
 * The one-shot `skipEntityId` excludes the immediately preceding surface's
 * zero-time re-contact (the marble starts exactly on it after a reflection).
 */
export function findNextContact(
  table: Table,
  state: SimState,
  index: BroadPhaseIndex,
): NextContactResult {
  const origin = state.pos
  const vel = state.vel
  if (vel.x === 0 && vel.y === 0) {
    return { next: null, undetermined: null, exactTests: 0, candidates: 0 }
  }
  const horizon = computeHorizon(table, origin, vel)
  const broad = index.candidates(origin, vel, horizon)
  let exactTests = 0
  const real: HitCandidate[] = []
  const excluded: HitCandidate[] = []

  // The zero-time re-contact exclusion applies only while the marble still
  // sits on the surface it just left. Once the origin has moved off the
  // surface (any non-collinear departure), the recorded surface is a normal
  // target again. This makes a bounce exactly on a quantum boundary safe:
  // the next tick's first query starts at the surface and still excludes it.
  let skipEntityId: string | null = state.skipEntityId
  if (skipEntityId) {
    const skipEntity = allEntities(table).find((e) => e.id === skipEntityId)
    if (!skipEntity || !pointOnSurface(origin, skipEntity, state.time)) skipEntityId = null
  }

  for (const entity of broad) {
    exactTests += 1
    const hit = solveEntity(entity, origin, vel, state.time, horizon)
    if (!hit) continue
    // Query starts at t=0: hits slightly before 0 are floating-point
    // re-detections of the surface we are standing on.
    if (hit.t < -ZERO_TIME_EPS) continue
    if (hit.t < 0) hit.t = 0
    if (skipEntityId === entity.id) {
      excluded.push({ entity, hit, recontact: true })
      continue
    }
    real.push({ entity, hit, recontact: false })
  }

  if (real.length === 0) {
    return { next: null, undetermined: null, exactTests, candidates: broad.length }
  }

  real.sort((a, b) => a.hit.t - b.hit.t)
  const nearest = real[0]
  const t0 = nearest.hit.t
  const nearSet = real.filter((h) => h.hit.t - t0 <= CONTACT_TIME_TOLERANCE)

  const reasons: string[] = []
  for (const h of nearSet) {
    if (h.hit.endpoint) reasons.push('线段端点命中：命中的是端点，法线方向不能确定')
    if (h.hit.indeterminateNormal) reasons.push('法线不能确定（共线或退化接触）')
  }
  const hasAmbiguous = nearSet.some((h) => h.hit.endpoint || h.hit.indeterminateNormal)

  if (nearSet.length > 1 && !hasAmbiguous) {
    reasons.push(
      `同一时刻（时间差 ≤ ${CONTACT_TIME_TOLERANCE} 秒）有 ${nearSet.length} 处接触，先后顺序未定`,
    )
  }

  // If the just-hit surface would be touched again at this same instant,
  // the only legally excludable one is that re-contact. Any *other* real
  // surface within 1e-9 s of the previous contact is a simultaneity case.
  if (excluded.length > 0 && t0 <= CONTACT_TIME_TOLERANCE) {
    reasons.push('上一处接触后 1e-9 秒内又发生接触，顺序不能确定')
    nearSet.push(...excluded)
  }

  if (reasons.length > 0) {
    const all = [...nearSet].sort((a, b) => a.hit.t - b.hit.t)
    const undetermined: UndeterminedInfo = {
      time: Math.min(...all.map((h) => h.hit.t)),
      reason: reasons[0],
      windowSeconds: Math.max(...all.map((h) => h.hit.t)) - Math.min(...all.map((h) => h.hit.t)),
      candidates: all.map<UndeterminedCandidate>((h) => ({
        entityId: h.entity.id,
        entityKind: h.entity.kind,
        entityName: labelOf(h.entity),
        time: h.hit.t,
        point: h.hit.point,
        normal: h.hit.normal,
        reason: h.recontact ? '刚发生的零时间接触（已按规则排除）' : reasons[0],
        tangent: h.hit.tangent,
      })),
    }
    return { next: null, undetermined, exactTests, candidates: broad.length }
  }

  return { next: nearest, undetermined: null, exactTests, candidates: broad.length }
}

/** True when the point lies on the surface of the entity at time t (boundary). */
function pointOnSurface(p: Vec2, entity: AnyEntity, t = 0): boolean {
  if (!isSegmentEntity(entity)) {
    const d = Math.hypot(p.x - entity.center.x, p.y - entity.center.y)
    return Math.abs(d - entity.radius) <= 1e-7
  }
  // A translating paddle is evaluated where it actually sits at this instant.
  const pose = hasMotion(entity) ? segmentAtTime(entity, t) : { a: entity.a, b: entity.b }
  const abx = pose.b.x - pose.a.x
  const aby = pose.b.y - pose.a.y
  const len = Math.hypot(abx, aby)
  if (len === 0) return false
  const u = ((p.x - pose.a.x) * abx + (p.y - pose.a.y) * aby) / (len * len)
  if (u < -1e-9 || u > 1 + 1e-9) return false
  const qx = pose.a.x + abx * u
  const qy = pose.a.y + aby * u
  return Math.hypot(p.x - qx, p.y - qy) <= 1e-7
}

interface SolvedHit extends RayHit {
  /** Paddle velocity at the contact; zero for every static surface. */
  w?: Vec2
}

/**
 * Exact solve for one entity. A translating segment is handled by
 * enumerating every motion interval the query horizon covers and keeping the
 * earliest legal root, so the start-time pose is never fed into a static
 * formula. All returned times are relative to the query origin.
 */
function solveEntity(
  entity: AnyEntity,
  origin: Vec2,
  vel: Vec2,
  now: number,
  horizon: number,
): SolvedHit | null {
  if (entity.kind === 'wall' || entity.kind === 'segment') {
    const seg = entity as SegmentEntity
    if (!hasMotion(seg)) {
      return raySegment(origin, vel, seg, 0)
    }
    const ab = sub(seg.b, seg.a)
    let best: MovingRayHit | null = null
    for (const interval of intervalsOver(seg, now, now + horizon)) {
      // Re-origin the world ray at the interval's first instant: the paddle
      // pose there is aLo, and the local solve spans exactly this interval.
      const s0 = interval.lo - now
      const intervalOrigin: Vec2 = { x: origin.x + vel.x * s0, y: origin.y + vel.y * s0 }
      const span = interval.hi - interval.lo
      const hit = rayMovingSegment(intervalOrigin, vel, interval.aAtLo, ab, interval.w, span)
      if (!hit) continue
      // Convert the local parameter back to query-relative time.
      const relTime = s0 + hit.t
      if (!best || relTime < best.t) {
        best = { ...hit, t: relTime }
      }
    }
    return best
  }
  return rayDisc(origin, vel, entity as DiscEntity, 0)
}

function computeHorizon(table: Table, origin: Vec2, vel: Vec2): number {
  const speed = length(vel)
  if (speed === 0) return 0
  const diag = Math.hypot(table.width, table.height)
  const d = Math.hypot(origin.x - table.width / 2, origin.y - table.height / 2) + diag
  return (1.5 * d) / speed
}

function labelOf(entity: AnyEntity): string {
  if (entity.name) return entity.name
  if (entity.kind === 'wall') return '边界'
  if (entity.kind === 'exit') return '出口'
  if (entity.kind === 'disc') return '圆盘'
  return '线段'
}

export interface AdvanceResult {
  contact: ContactRecord | null
  undetermined: UndeterminedInfo | null
}

/**
 * Advances physical time by exactly dt seconds. Contacts are resolved at
 * their exact instants; the marble never tunnels through a thin segment,
 * because intersection is solved analytically rather than sampled.
 *
 * The render loop is irrelevant here: the caller supplies fixed physical
 * quanta. Repeated single-step requests advance the same total amount.
 */
export function advanceBy(engine: Engine, dt: number): AdvanceResult {
  const state = engine.state
  if (!(dt >= 0)) throw new Error('advanceBy requires dt >= 0')
  if (state.status === 'won' || state.status === 'undetermined' || state.status === 'contact-limit') {
    return { contact: null, undetermined: state.undetermined }
  }
  if (dt === 0) return { contact: null, undetermined: null }

  const budget = engine.options.maxContactsPerTick
  const targetTime = state.time + dt
  let lastContact: ContactRecord | null = null
  let contactsThisTick = 0

  while (true) {
    const remaining = targetTime - state.time
    if (remaining <= ZERO_TIME_EPS) {
      // Finish the quantum without losing the sub-epsilon remainder. The
      // render loop never decides physics; only fixed quanta do.
      if (remaining > 0) state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    const result = findNextContact(engine.table, state, engine.index)
    // The re-contact exclusion is released by the next query automatically
    // (findNextContact drops it as soon as the marble has left the surface),
    // so no unconditional clearing happens here.
    state.stats.exactTests += result.exactTests
    state.stats.broadPhaseCandidates += result.candidates

    if (result.undetermined) {
      state.pos = pointAhead(state.pos, state.vel, result.undetermined.time)
      state.time += result.undetermined.time
      state.status = 'undetermined'
      state.undetermined = result.undetermined
      return { contact: lastContact, undetermined: result.undetermined }
    }
    if (!result.next) {
      // Closed tables always produce a wall hit within the horizon; this
      // branch only guards numerical corner cases.
      state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    const candidate = result.next
    const hitTime = candidate.hit.t

    if (hitTime > remaining) {
      // Contact lies beyond this quantum boundary: coast to the boundary.
      state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    // Move exactly to the contact instant.
    state.pos = pointAhead(state.pos, state.vel, hitTime)
    state.time += hitTime

    const entity = candidate.entity
    const isExit = entity.kind === 'exit'
    const incoming: Vec2 = { x: state.vel.x, y: state.vel.y }
    let outgoing: Vec2 = incoming
    let success = false

    if (isExit) {
      success = true
    } else if (candidate.hit.tangent) {
      // A grazing disc touch is recorded but does not change velocity.
      outgoing = incoming
    } else if ((candidate.hit as SolvedHit).w) {
      // Moving paddle: reflect the relative velocity in the paddle frame,
      // then add the paddle velocity back.
      outgoing = reflectMoving(incoming, (candidate.hit as SolvedHit).w!, candidate.hit.normal)
    } else {
      outgoing = reflect(incoming, candidate.hit.normal)
    }

    const contact: ContactRecord = {
      index: state.nextContactIndex,
      time: state.time,
      entityId: entity.id,
      entityKind: entity.kind,
      entityName: labelOf(entity),
      point: { x: state.pos.x, y: state.pos.y },
      normal: { x: candidate.hit.normal.x, y: candidate.hit.normal.y },
      incoming,
      outgoing,
      tangent: candidate.hit.tangent,
      success,
      exactTests: result.exactTests,
      broadPhaseCandidates: result.candidates,
    }
    state.contacts.push(contact)
    state.nextContactIndex += 1
    state.stats.events += 1
    lastContact = contact
    contactsThisTick += 1

    if (success) {
      state.status = 'won'
      return { contact, undetermined: null }
    }

    state.vel = outgoing
    // Exclude exactly this surface for the immediately following query.
    state.skipEntityId = entity.id
    state.skipAtTime = state.time

    if (contactsThisTick > budget) {
      state.status = 'contact-limit'
      state.limitReason = `单次推进超过 ${budget} 次接触（安全阀，不属于物理模型）`
      return { contact, undetermined: null }
    }
  }
}

function pointAhead(origin: Vec2, vel: Vec2, dt: number): Vec2 {
  return { x: origin.x + vel.x * dt, y: origin.y + vel.y * dt }
}

/** Validates the launch point against all solid entities and the exit rule. */
export function validateLaunch(
  table: Table,
  pos: Vec2,
  vel: Vec2,
): { ok: boolean; errors: string[]; startsInExit: boolean } {
  const errors: string[] = []
  const eps = 1e-9
  if (pos.x < -eps || pos.x > table.width + eps || pos.y < -eps || pos.y > table.height + eps) {
    errors.push('发射点超出桌面范围')
  }
  if (vel.x === 0 && vel.y === 0) errors.push('发射速度不能为零')
  if (!(table.exit.radius > 0)) errors.push('出口半径必须为正数')
  const exitDist = Math.hypot(pos.x - table.exit.center.x, pos.y - table.exit.center.y)
  // Touching the exit is success; a launch point on or inside the exit wins
  // immediately (the exit is an absorbing disc, not a solid obstacle).
  const startsInExit = exitDist <= table.exit.radius + GEOMETRY_EPS
  for (const entity of allEntities(table)) {
    if (entity.kind === 'exit') continue
    if (entity.kind === 'disc' || entity.kind === 'segment') {
      const entityProblem = validateEntity(entity)
      if (entityProblem) errors.push(entityProblem)
    }
    if (insideEntity(pos, entity)) {
      errors.push(`发射点位于实体「${labelOf(entity)}」内部或其边界上`)
      break
    }
  }
  return { ok: errors.length === 0, errors, startsInExit }
}

export function validateEntity(entity: SegmentEntity | DiscEntity): string | null {
  if (!isSegmentEntity(entity)) {
    if (!(entity.radius > 0)) return '圆盘半径必须为正数'
    if (!Number.isFinite(entity.center.x) || !Number.isFinite(entity.center.y)) return '圆盘中心坐标无效'
    return null
  }
  const d = Math.hypot(entity.b.x - entity.a.x, entity.b.y - entity.a.y)
  if (d < 1e-9) return '线段端点必须互不相同'
  if (
    !Number.isFinite(entity.a.x) ||
    !Number.isFinite(entity.a.y) ||
    !Number.isFinite(entity.b.x) ||
    !Number.isFinite(entity.b.y)
  ) {
    return '线段端点坐标无效'
  }
  return validateMotion(entity)
}

/** Compares the recorded bounce sequence for save/restore determinism. */
export function sameContactSequence(a: SimState, b: SimState): boolean {
  if (a.status !== b.status) return false
  if (a.contacts.length !== b.contacts.length) return false
  if (Math.abs(a.time - b.time) > CONTACT_TIME_TOLERANCE) return false
  return a.contacts.every((c, i) => {
    const d = b.contacts[i]
    return (
      c.index === d.index &&
      c.entityKind === d.entityKind &&
      c.tangent === d.tangent &&
      c.success === d.success &&
      Math.abs(c.time - d.time) <= CONTACT_TIME_TOLERANCE &&
      distanceSq(c.point, d.point) <= 1e-12
    )
  })
}

export function statsOf(state: SimState): SolverStats {
  return { ...state.stats }
}

export function broadPhaseLabel(kind: BroadPhase): string {
  return kind === 'bvh' ? '空间哈希（稀疏精确求交）' : '逐个扫描（全量精确求交）'
}
