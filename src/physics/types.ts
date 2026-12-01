import type { Vec2 } from './geometry'

export type EntityKind = 'wall' | 'segment' | 'disc' | 'exit'

/**
 * One key moment of a translating paddle. The whole segment sits at
 * (position, position + direction*length) at time `time`; between two
 * consecutive keyframes it translates at constant velocity, keeping its
 * length and orientation. Before the first and after the last keyframe the
 * paddle is stationary. Keyframe times must be strictly increasing.
 */
export interface MotionKeyframe {
  /** Physical time in seconds (strictly increasing within a track). */
  time: number
  /** Position of endpoint A at this key moment. */
  a: Vec2
  /** Position of endpoint B at this moment (same length/orientation at every keyframe). */
  b: Vec2
}

/** A piecewise-constant-velocity translation track attached to a segment. */
export interface TranslationTrack {
  keyframes: MotionKeyframe[]
}

/** A finite, solid line segment. Walls and user obstacles share this shape. */
export interface SegmentEntity {
  id: string
  kind: 'wall' | 'segment'
  a: Vec2
  b: Vec2
  name?: string
  /**
   * When present, the segment is a translating paddle. The stored a/b are
   * the geometry at t = 0 (also the first keyframe's position); the engine
   * never substitutes a start-time snapshot into a static intersection.
   */
  motion?: TranslationTrack
}

/** A solid disc. The exit is a disc too, but it absorbs instead of reflecting. */
export interface DiscEntity {
  id: string
  kind: 'disc' | 'exit'
  center: Vec2
  radius: number
  name?: string
}

export type Obstacle = SegmentEntity | DiscEntity

export type AnyEntity = SegmentEntity | DiscEntity

export function isSegmentEntity(entity: AnyEntity): entity is SegmentEntity {
  return entity.kind === 'wall' || entity.kind === 'segment'
}

export function isDiscEntity(entity: AnyEntity): entity is DiscEntity {
  return entity.kind === 'disc' || entity.kind === 'exit'
}

export interface EmitterSettings {
  x: number
  y: number
  angleDeg: number
  speed: number
}

export interface Table {
  width: number
  height: number
  obstacles: Obstacle[]
  exit: { center: Vec2; radius: number }
}

export interface Level {
  id: string
  name: string
  version: number
  description: string
  tag: 'direct' | 'bank' | 'dense' | 'paddle'
  table: Table
  emitter: EmitterSettings
}

export interface Project {
  id: 'current'
  levelId: string
  levels: Level[]
  updatedAt: number
}

export interface ContactRecord {
  /** Serial contact index, starting at 0 for the first contact of a shot. */
  index: number
  time: number
  entityId: string
  entityKind: EntityKind
  entityName: string
  point: Vec2
  normal: Vec2
  incoming: Vec2
  outgoing: Vec2
  tangent: boolean
  /** True when the contact ended the run successfully at the exit. */
  success: boolean
  /** Exact segment/disc intersection tests spent finding this contact. */
  exactTests: number
  /** Candidate entities visited by the broad phase. */
  broadPhaseCandidates: number
}

export interface UndeterminedCandidate {
  entityId: string
  entityKind: EntityKind
  entityName: string
  time: number
  point: Vec2 | null
  normal: Vec2 | null
  reason: string
  tangent: boolean
}

export interface UndeterminedInfo {
  time: number
  reason: string
  candidates: UndeterminedCandidate[]
  /** Relative time span between the earliest and latest candidate (seconds). */
  windowSeconds: number
}

export type SimStatus = 'flying' | 'undetermined' | 'won' | 'contact-limit'

export interface SolverStats {
  exactTests: number
  broadPhaseCandidates: number
  events: number
}

export interface SimState {
  time: number
  pos: Vec2
  vel: Vec2
  status: SimStatus
  contacts: ContactRecord[]
  nextContactIndex: number
  undetermined: UndeterminedInfo | null
  stats: SolverStats
  /** Exclusion of the zero-time re-contact right after a reflection/tangent. */
  skipEntityId: string | null
  skipAtTime: number
  /** Same-surface re-contact is ignored only inside this time window (seconds). */
  skipWindow: number
  /** True when the shot begins strictly inside the exit and wins at t = 0. */
  startedInExit: boolean
  /** Set when the advance safety valve tripped. */
  limitReason: string | null
}

export type BroadPhase = 'scan' | 'bvh'

export interface EngineOptions {
  broadPhase: BroadPhase
  /** Fixed physical-time quantum used by play/step. Rendering never dictates physics. */
  tickSeconds: number
  /** Safety valve, not part of the physical model. */
  maxContactsPerTick: number
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  broadPhase: 'bvh',
  tickSeconds: 1 / 240,
  maxContactsPerTick: 1024,
}

/** The contact time window from the task specification. */
export const CONTACT_TIME_TOLERANCE = 1e-9
/** Geometric tolerance used for boundary/endpoint/tangency classification. */
export const GEOMETRY_EPS = 1e-9
/** Parameter/time tolerance that identifies a re-contact at the same instant. */
export const ZERO_TIME_EPS = 1e-12

export interface ShotSummary {
  levelId: string
  levelName: string
  levelVersion: number
  time: number
  status: SimStatus
  contactCount: number
  stats: SolverStats
}

export interface SaveRecord {
  id: string
  createdAt: number
  label: string
  levelId: string
  levelName: string
  levelVersion: number
  table: Table
  emitter: EmitterSettings
  state: SimState
  options: EngineOptions
  /** Explicit flag: persisting a static layout is rejected because a shot snapshots the table at start. */
  snapshotFrozen: true
}

export interface ValidationIssue {
  severity: 'error' | 'warning'
  message: string
  entityId?: string
}

export function wallEntities(table: Table): SegmentEntity[] {
  const w = table.width
  const h = table.height
  return [
    { id: 'wall-top', kind: 'wall', name: '上边界', a: { x: 0, y: 0 }, b: { x: w, y: 0 } },
    { id: 'wall-right', kind: 'wall', name: '右边界', a: { x: w, y: 0 }, b: { x: w, y: h } },
    { id: 'wall-bottom', kind: 'wall', name: '下边界', a: { x: w, y: h }, b: { x: 0, y: h } },
    { id: 'wall-left', kind: 'wall', name: '左边界', a: { x: 0, y: h }, b: { x: 0, y: 0 } },
  ]
}

export function allEntities(table: Table): Array<SegmentEntity | DiscEntity> {
  const exitEntity: DiscEntity = {
    id: 'exit',
    kind: 'exit',
    name: '出口',
    center: table.exit.center,
    radius: table.exit.radius,
  }
  return [...wallEntities(table), ...table.obstacles, exitEntity]
}

export function entityName(entity: SegmentEntity | DiscEntity): string {
  if (entity.name) return entity.name
  return entity.kind === 'wall' ? entity.id : entity.id
}

export function cloneTable(table: Table): Table {
  return {
    width: table.width,
    height: table.height,
    exit: { center: { ...table.exit.center }, radius: table.exit.radius },
    obstacles: table.obstacles.map((o) =>
      isSegmentEntity(o)
        ? {
            ...o,
            a: { ...o.a },
            b: { ...o.b },
            motion: o.motion
              ? { keyframes: o.motion.keyframes.map((k) => ({ time: k.time, a: { ...k.a }, b: { ...k.b } })) }
              : undefined,
          }
        : { ...o, center: { ...o.center } },
    ),
  }
}

export function cloneEmitter(emitter: EmitterSettings): EmitterSettings {
  return { ...emitter }
}

export function cloneSimState(state: SimState): SimState {
  return {
    time: state.time,
    pos: { ...state.pos },
    vel: { ...state.vel },
    status: state.status,
    contacts: state.contacts.map((c) => ({
      ...c,
      point: { ...c.point },
      normal: { ...c.normal },
      incoming: { ...c.incoming },
      outgoing: { ...c.outgoing },
    })),
    nextContactIndex: state.nextContactIndex,
    undetermined: state.undetermined
      ? {
          ...state.undetermined,
          candidates: state.undetermined.candidates.map((c) => ({
            ...c,
            point: c.point ? { ...c.point } : null,
            normal: c.normal ? { ...c.normal } : null,
          })),
        }
      : null,
    stats: { ...state.stats },
    skipEntityId: state.skipEntityId,
    skipAtTime: state.skipAtTime,
    skipWindow: state.skipWindow,
    startedInExit: state.startedInExit,
    limitReason: state.limitReason,
  }
}
