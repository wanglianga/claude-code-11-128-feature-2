import type { SegmentEntity, TranslationTrack, MotionKeyframe } from './types'
import type { Vec2 } from './geometry'

/**
 * Kinematics of translating paddles.
 *
 * A paddle keeps the length and orientation of its base segment (a, b) and
 * moves along a piecewise linear track of keyframes:
 *   - before the first keyframe it rests at the first keyframe's position;
 *   - between keyframes i and i+1 it translates at CONSTANT velocity
 *     w_i = (p_{i+1} - p_i) / (t_{i+1} - t_i);
 *   - after the last keyframe it rests again;
 *   - it never rotates.
 *
 * At an exact keyframe time the position is continuous (both adjacent
 * segments meet there) and the RIGHT-hand interval's velocity is used.
 * All times here are absolute physical seconds from shot start.
 */

export function hasMotion(seg: SegmentEntity): seg is SegmentEntity & { motion: TranslationTrack } {
  return Boolean(seg.motion && seg.motion.keyframes.length >= 2)
}

function lerpPoint(p0: Vec2, p1: Vec2, f: number): Vec2 {
  return { x: p0.x + (p1.x - p0.x) * f, y: p0.y + (p1.y - p0.y) * f }
}

/** Segment endpoints at absolute time t (resting beyond both track ends). */
export function segmentAtTime(seg: SegmentEntity, t: number): { a: Vec2; b: Vec2 } {
  const kfs = seg.motion?.keyframes
  if (!kfs || kfs.length < 2) return { a: { ...seg.a }, b: { ...seg.b } }
  if (t <= kfs[0].time) return { a: { ...kfs[0].a }, b: { ...kfs[0].b } }
  for (let i = 0; i < kfs.length - 1; i += 1) {
    const k0 = kfs[i]
    const k1 = kfs[i + 1]
    if (t < k1.time) {
      const f = (t - k0.time) / (k1.time - k0.time)
      return { a: lerpPoint(k0.a, k1.a, f), b: lerpPoint(k0.b, k1.b, f) }
    }
  }
  const last = kfs[kfs.length - 1]
  return { a: { ...last.a }, b: { ...last.b } }
}

/**
 * Translation velocity w(t), RIGHT-continuous at keyframe times: at the exact
 * key moment the interval to its right supplies the velocity. The resting
 * head and tail return the zero vector.
 */
export function segmentVelocityAt(seg: SegmentEntity, t: number): Vec2 {
  const kfs = seg.motion?.keyframes
  if (!kfs || kfs.length < 2) return { x: 0, y: 0 }
  if (t < kfs[0].time) return { x: 0, y: 0 }
  for (let i = 0; i < kfs.length - 1; i += 1) {
    const k0 = kfs[i]
    const k1 = kfs[i + 1]
    if (t < k1.time) {
      const dt = k1.time - k0.time
      return { x: (k1.a.x - k0.a.x) / dt, y: (k1.a.y - k0.a.y) / dt }
    }
  }
  return { x: 0, y: 0 }
}

export interface MotionInterval {
  /** Inclusive interval start (absolute seconds). */
  lo: number
  /** Interval end (absolute seconds). Infinity for the resting tail. */
  hi: number
  /** Constant paddle velocity on [lo, hi); right-continuous at lo. */
  w: Vec2
  /** Endpoint A position at time lo. */
  aAtLo: Vec2
}

/**
 * Enumerates every motion interval overlapping [start, end]. A keyframe
 * instant appears in BOTH adjacent intervals; the per-interval solver
 * rejects a hit landing on an interval's upper end, so the right-hand
 * interval solves that instant with the correct (right-side) velocity.
 */
export function intervalsOver(seg: SegmentEntity, start: number, end: number): MotionInterval[] {
  const kfs = seg.motion?.keyframes
  if (!kfs || kfs.length < 2) {
    return [{ lo: start, hi: end, w: { x: 0, y: 0 }, aAtLo: { ...seg.a } }]
  }
  const out: MotionInterval[] = []
  const t0 = kfs[0].time
  // Resting head: stationary at the first keyframe.
  if (start < t0) {
    out.push({
      lo: start,
      hi: Math.min(end, t0),
      w: { x: 0, y: 0 },
      aAtLo: { ...kfs[0].a },
    })
  }
  for (let i = 0; i < kfs.length - 1; i += 1) {
    const k0 = kfs[i]
    const k1 = kfs[i + 1]
    const lo = Math.max(start, k0.time)
    const hi = Math.min(end, k1.time)
    if (hi < lo) continue
    const dt = k1.time - k0.time
    const w = { x: (k1.a.x - k0.a.x) / dt, y: (k1.a.y - k0.a.y) / dt }
    // When the query starts inside this interval, anchor A has already
    // translated for (lo - k0.time); aAtLo must be the pose AT lo.
    const lead = lo - k0.time
    out.push({
      lo,
      hi,
      w,
      aAtLo: { x: k0.a.x + w.x * lead, y: k0.a.y + w.y * lead },
    })
  }
  // Resting tail.
  const last = kfs[kfs.length - 1]
  if (end > last.time) {
    out.push({
      lo: Math.max(start, last.time),
      hi: end,
      w: { x: 0, y: 0 },
      aAtLo: { ...last.a },
    })
  }
  return out
}

/** Axis-aligned bounding box covering every keyframe (the full sweep). */
export function motionBounds(seg: SegmentEntity): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const kfs = seg.motion?.keyframes
  if (!kfs || kfs.length < 2) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const k of kfs) {
    minX = Math.min(minX, k.a.x, k.b.x)
    minY = Math.min(minY, k.a.y, k.b.y)
    maxX = Math.max(maxX, k.a.x, k.b.x)
    maxY = Math.max(maxY, k.a.y, k.b.y)
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Structural validation of a translation track. Returns an error message or
 * null. Every keyframe must share the base segment's exact direction vector
 * (b - a), times must be finite, non-negative and strictly increasing.
 */
export function validateMotion(seg: SegmentEntity): string | null {
  const track = seg.motion
  if (!track) return null
  const kfs = track.keyframes
  if (!Array.isArray(kfs) || kfs.length < 2) return '平移挡板至少需要两个关键时刻'
  const abx = seg.b.x - seg.a.x
  const aby = seg.b.y - seg.a.y
  const len = Math.hypot(abx, aby)
  if (!(len > 0)) return '线段端点必须互不相同'
  let prevTime = -Infinity
  for (let i = 0; i < kfs.length; i += 1) {
    const k = kfs[i]
    if (!k || !Number.isFinite(k.time) || !Number.isFinite(k.a.x) || !Number.isFinite(k.a.y) ||
        !Number.isFinite(k.b.x) || !Number.isFinite(k.b.y)) {
      return `第 ${i + 1} 个关键时刻包含无效坐标`
    }
    if (k.time < 0) return `第 ${i + 1} 个关键时刻不能为负`
    if (k.time <= prevTime) return '关键时刻必须严格递增'
    prevTime = k.time
    const dx = k.b.x - k.a.x
    const dy = k.b.y - k.a.y
    if (Math.hypot(dx - abx, dy - aby) > 1e-7 * Math.max(1, len)) {
      return `第 ${i + 1} 个关键时刻的线段长度或朝向与基准线段不一致`
    }
  }
  const k0 = kfs[0]
  if (Math.hypot(k0.a.x - seg.a.x, k0.a.y - seg.a.y) > 1e-7 ||
      Math.hypot(k0.b.x - seg.b.x, k0.b.y - seg.b.y) > 1e-7) {
    return '首个关键时刻必须与线段当前位置一致'
  }
  return null
}

/** Builds a two-keyframe track starting at the segment's current position. */
export function createTrack(seg: SegmentEntity, endTime: number, endA: Vec2): TranslationTrack {
  const abx = seg.b.x - seg.a.x
  const aby = seg.b.y - seg.a.y
  const k0: MotionKeyframe = { time: 0, a: { ...seg.a }, b: { ...seg.b } }
  const k1: MotionKeyframe = {
    time: Math.max(1e-6, endTime),
    a: { ...endA },
    b: { x: endA.x + abx, y: endA.y + aby },
  }
  return { keyframes: [k0, k1] }
}

/** Translates the base segment and every keyframe by the same delta. */
export function shiftTrack(track: TranslationTrack, dx: number, dy: number): TranslationTrack {
  return {
    keyframes: track.keyframes.map((k) => ({
      time: k.time,
      a: { x: k.a.x + dx, y: k.a.y + dy },
      b: { x: k.b.x + dx, y: k.b.y + dy },
    })),
  }
}
