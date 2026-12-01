import type { AnyEntity, DiscEntity, SegmentEntity } from './types'
import { GEOMETRY_EPS, ZERO_TIME_EPS } from './types'
import type { Vec2 } from './geometry'
import { dot, perp, sub, isSegmentLike } from './geometry'
export interface RayHit {
  /** Ray parameter in seconds (not arc length): p(t) = origin + vel * t. */
  t: number
  /** Hit point. */
  point: Vec2
  /** Unit normal pointing away from the solid (the direction the marble is pushed). */
  normal: Vec2
  /** True when the ray touches the surface without crossing it (grazing disc). */
  tangent: boolean
  /** True when the hit is exactly at a segment endpoint (normal undetermined). */
  endpoint: boolean
  /** True when the trajectory runs along the segment line (no unique instant). */
  collinear: boolean
  /** True when no unique normal can be produced (e.g. a degenerate disc hit). */
  indeterminateNormal: boolean
}

/**
 * Ray vs finite segment. The marble is a radius-less point, so the segment is
 * a solid double-sided barrier. Returns the first positive-time crossing,
 * with an exact intersection solve (never a sampled-position test).
 *
 * A ray that runs exactly along the segment's line, or that strikes an
 * endpoint, yields an "undetermined" hit: the caller must pause rather than
 * invent a normal/ordering.
 */
export function raySegment(
  origin: Vec2,
  vel: Vec2,
  seg: SegmentEntity,
  minT: number,
): RayHit | null {
  const ab = sub(seg.b, seg.a)
  const abLenSq = dot(ab, ab)
  if (abLenSq === 0) return null

  const n = perp(ab)
  const nLen = Math.sqrt(abLenSq)
  const unitN: Vec2 = { x: n.x / nLen, y: n.y / nLen }
  const distToLine = dot(sub(seg.a, origin), unitN)
  const denom = dot(vel, unitN)

  if (Math.abs(denom) < 1e-15) {
    // Motion parallel to the segment line. Only a collinear trajectory can
    // interact; then the contact instant is not uniquely defined.
    if (Math.abs(distToLine) > GEOMETRY_EPS) return null
    const du = dot(vel, ab) / abLenSq // parameter units per second
    if (du === 0) return null
    const u0 = dot(sub(origin, seg.a), ab) / abLenSq
    const tA = (0 - u0) / du
    const tB = (1 - u0) / du
    const tLo = Math.min(tA, tB)
    const tHi = Math.max(tA, tB)
    if (tHi < minT - ZERO_TIME_EPS) return null
    const t = Math.max(minT, tLo)
    if (t > tHi + ZERO_TIME_EPS) return null
    return {
      t,
      point: { x: origin.x + vel.x * t, y: origin.y + vel.y * t },
      normal: unitN,
      tangent: false,
      endpoint: false,
      collinear: true,
      indeterminateNormal: true,
    }
  }

  const t = distToLine / denom
  if (!(t >= minT - ZERO_TIME_EPS)) return null

  const hit = { x: origin.x + vel.x * t, y: origin.y + vel.y * t }
  const u = dot(sub(hit, seg.a), ab) / abLenSq
  const sceneScale = Math.max(1, Math.sqrt(abLenSq))
  if (u < -1e-12 || u > 1 + 1e-12) return null

  // Outward direction opposes the incoming motion so the marble actually
  // leaves the barrier after the spec's mirror reflection.
  const normal: Vec2 = denom > 0 ? { x: -unitN.x, y: -unitN.y } : unitN

  const hitTol = 1e-9 * sceneScale
  const endpoint = u <= 1e-12 || u >= 1 - 1e-12
  let point: Vec2 = hit
  if (endpoint) {
    const dA = Math.hypot(hit.x - seg.a.x, hit.y - seg.a.y)
    const dB = Math.hypot(hit.x - seg.b.x, hit.y - seg.b.y)
    if (dA <= hitTol) point = { x: seg.a.x, y: seg.a.y }
    else if (dB <= hitTol) point = { x: seg.b.x, y: seg.b.y }
    else return null
  }

  return {
    t,
    point,
    normal,
    tangent: false,
    endpoint,
    collinear: false,
    indeterminateNormal: false,
  }
}

/**
 * Ray vs solid disc, solved by the quadratic |o + vt - c|^2 = r^2.
 *
 * Only boundary *entries* are contacts: after a contact the marble reflects
 * outward, so the exit root of the same chord is never a fresh event.
 * A double root is classified as a grazing touch: it is recorded but the
 * velocity is unchanged. Launch-inside cases are rejected by validation, so
 * they are only a numerical guard here.
 */
export function rayDisc(
  origin: Vec2,
  vel: Vec2,
  disc: DiscEntity,
  minT: number,
): RayHit | null {
  if (!(disc.radius > 0)) return null
  const cx = disc.center.x
  const cy = disc.center.y
  const ox = origin.x - cx
  const oy = origin.y - cy
  const vv = vel.x * vel.x + vel.y * vel.y
  if (vv === 0) return null

  const b = 2 * (ox * vel.x + oy * vel.y)
  const c = ox * ox + oy * oy - disc.radius * disc.radius

  // Closest approach along the (infinite) ray line.
  const tClose = -b / (2 * vv)
  const qx = ox + vel.x * tClose
  const qy = oy + vel.y * tClose
  const dmin2 = qx * qx + qy * qy
  const r2 = disc.radius * disc.radius
  const tolG = 1e-9 * Math.max(1, r2)

  if (Math.abs(dmin2 - r2) <= tolG) {
    // Grazing touch: classified as tangent. Contact at the closest point,
    // if that instant is still ahead of us.
    if (tClose < minT - ZERO_TIME_EPS) return null
    const t = Math.max(tClose, minT)
    const px = ox + vel.x * t
    const py = oy + vel.y * t
    const nlen = Math.hypot(px, py)
    if (nlen === 0 || !(nlen > 0)) {
      return {
        t,
        point: { x: cx + px, y: cy + py },
        normal: { x: 0, y: 0 },
        tangent: true,
        endpoint: false,
        collinear: false,
        indeterminateNormal: true,
      }
    }
    return {
      t,
      point: { x: cx + px, y: cy + py },
      normal: { x: px / nlen, y: py / nlen },
      tangent: true,
      endpoint: false,
      collinear: false,
      indeterminateNormal: false,
    }
  }

  if (dmin2 < r2) {
    const disc4 = b * b - 4 * vv * c
    const sq = Math.sqrt(Math.max(0, disc4))
    const q = -0.5 * (b + (b >= 0 ? sq : -sq))
    const r1 = q === 0 ? 0 : c / q
    const r2root = q === 0 ? 0 : q / vv
    const roots: [number, number] = r1 < r2root ? [r1, r2root] : [r2root, r1]
    for (const t of roots) {
      if (!(t >= minT - ZERO_TIME_EPS)) continue
      const tt = Math.max(t, minT)
      const px = ox + vel.x * tt
      const py = oy + vel.y * tt
      const nx = px / disc.radius
      const ny = py / disc.radius
      // Entry test: the boundary normal must oppose the motion.
      if (vel.x * nx + vel.y * ny < 0) {
        return {
          t: tt,
          point: { x: cx + px, y: cy + py },
          normal: { x: nx, y: ny },
          tangent: false,
          endpoint: false,
          collinear: false,
          indeterminateNormal: false,
        }
      }
    }
    return null
  }

  return null
}

/** True when p is inside or on the boundary of a solid entity. */
export function insideEntity(p: Vec2, entity: AnyEntity): boolean {
  if (!isSegmentLike(entity)) {
    const d = Math.hypot(p.x - entity.center.x, p.y - entity.center.y)
    return d <= entity.radius + GEOMETRY_EPS
  }
  const a = entity.a
  const b = entity.b
  const abx = b.x - a.x
  const aby = b.y - a.y
  const lenSq = abx * abx + aby * aby
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y) <= GEOMETRY_EPS
  const u = ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq
  if (u < 0 || u > 1) return false
  const qx = a.x + abx * u
  const qy = a.y + aby * u
  return Math.hypot(p.x - qx, p.y - qy) <= GEOMETRY_EPS
}

/** True when a point lies exactly on a boundary within geometric tolerance. */
export function onEntityBoundary(p: Vec2, entity: AnyEntity): boolean {
  if (!isSegmentLike(entity)) {
    const d = Math.hypot(p.x - entity.center.x, p.y - entity.center.y)
    return Math.abs(d - entity.radius) <= GEOMETRY_EPS
  }
  const a = entity.a
  const b = entity.b
  const abx = b.x - a.x
  const aby = b.y - a.y
  const lenSq = abx * abx + aby * aby
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y) <= GEOMETRY_EPS
  const u = ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq
  if (u < 0 || u > 1) return false
  const qx = a.x + abx * u
  const qy = a.y + aby * u
  return Math.hypot(p.x - qx, p.y - qy) <= GEOMETRY_EPS
}

/** Mirrors v about a unit normal: v' = v - 2(v·n)n. */
export function reflect(v: Vec2, n: Vec2): Vec2 {
  const d = dot(v, n)
  return { x: v.x - 2 * d * n.x, y: v.y - 2 * d * n.y }
}

export interface MovingRayHit extends RayHit {
  /** Paddle translation velocity w at the contact instant. */
  w: Vec2
}

/**
 * True when a local contact parameter sits on the interval's upper
 * keyframe. The tolerance scales with the interval length so a query
 * beginning inside a short interval still snaps the boundary root to the
 * right-hand interval despite floating-point rounding.
 */
function isAtUpperBoundary(s: number, span: number): boolean {
  // A sub-epsilon interval means the query origin already sits on the
  // keyframe (floating noise); the right-hand interval owns that instant.
  if (span <= ZERO_TIME_EPS) return true
  const tol = Math.max(ZERO_TIME_EPS, span * 1e-12)
  return s >= span - tol
}

/**
 * Ray vs a uniformly translating segment on ONE motion interval, solved in
 * the paddle's reference frame:
 *
 *   marble relative position r(s) = origin + v*s - (aLo + w*s)
 *   relative velocity            vr  = v - w
 *
 * so the solve is a static ray-segment test with the ray (origin - aLo, vr)
 * against the fixed segment (0, ab). On an infinite line a non-negative root
 * already means the RELATIVE trajectory reaches and crosses the surface
 * (distance and relative velocity share a sign), so a separating or
 * outrun paddle simply yields no forward root — no reflection is invented.
 * The finite-length parameter u in [0,1] then rejects roots on the extension.
 *
 * `aLo` is endpoint A at the interval start; the local parameter s is zero
 * there and the returned t is that LOCAL time (the caller adds the interval
 * offset). A hit whose s reaches the interval end is rejected — the
 * right-hand interval solves the same keyframe instant with its velocity.
 */
export function rayMovingSegment(
  origin: Vec2,
  vel: Vec2,
  aLo: Vec2,
  ab: Vec2,
  w: Vec2,
  span: number,
): MovingRayHit | null {
  const abLenSq = dot(ab, ab)
  if (abLenSq === 0) return null

  const n = perp(ab)
  const nLen = Math.sqrt(abLenSq)
  const unitN: Vec2 = { x: n.x / nLen, y: n.y / nLen }

  // Relative ray: starts at (origin - aLo), direction vr = v - w.
  const relOrigin: Vec2 = { x: origin.x - aLo.x, y: origin.y - aLo.y }
  const vr: Vec2 = { x: vel.x - w.x, y: vel.y - w.y }
  // Static-form distance: (segment origin 0) - relOrigin, projected on n.
  const distToLine = -(relOrigin.x * unitN.x + relOrigin.y * unitN.y)
  const denom = dot(vr, unitN)

  if (Math.abs(denom) < 1e-15) {
    // Relative motion parallel to the segment line. A collinear relative
    // trajectory has no unique contact instant; surface that as the same
    // "indeterminate normal" case as the static solver.
    if (Math.abs(distToLine) > GEOMETRY_EPS) return null
    const du = dot(vr, ab) / abLenSq
    if (du === 0) return null
    const u0 = dot(relOrigin, ab) / abLenSq
    const tA = (0 - u0) / du
    const tB = (1 - u0) / du
    const sLo = Math.min(tA, tB)
    const sHi = Math.max(tA, tB)
    if (sHi < -ZERO_TIME_EPS) return null
    const s = Math.max(0, sLo)
    if (s > sHi + ZERO_TIME_EPS || s > span + ZERO_TIME_EPS) return null
    if (isAtUpperBoundary(s, span)) return null
    const point = { x: origin.x + vel.x * s, y: origin.y + vel.y * s }
    return {
      t: s,
      point,
      normal: unitN,
      tangent: false,
      endpoint: false,
      collinear: true,
      indeterminateNormal: true,
      w: { ...w },
    }
  }

  const s = distToLine / denom
  if (s < -ZERO_TIME_EPS) return null
  if (s > span + ZERO_TIME_EPS) return null
  // A contact exactly on the interval's upper keyframe belongs to the next
  // interval (right-hand velocity rule); reject it here. The tolerance is
  // relative, so a query that starts inside a short interval still snaps a
  // boundary root deterministically instead of keeping two epsilon-apart roots.
  if (isAtUpperBoundary(s, span)) return null

  // For an infinite line, s >= 0 already means the RELATIVE trajectory
  // reaches and crosses the surface (distToLine and denom share a sign):
  // the marble genuinely enters the paddle side rather than separating.
  const ss = Math.max(0, s)
  const hit = { x: origin.x + vel.x * ss, y: origin.y + vel.y * ss }
  // Segment parameter uses the moving endpoint at the contact instant.
  const aAtHit: Vec2 = { x: aLo.x + w.x * ss, y: aLo.y + w.y * ss }
  const u = dot(sub(hit, aAtHit), ab) / abLenSq
  const sceneScale = Math.max(1, Math.sqrt(abLenSq))
  if (u < -1e-12 || u > 1 + 1e-12) return null

  // Normal opposes the incoming RELATIVE motion so the paddle-frame mirror
  // reflection pushes the marble back out of the barrier.
  const normal: Vec2 = denom > 0 ? { x: -unitN.x, y: -unitN.y } : unitN

  const endpoint = u <= 1e-12 || u >= 1 - 1e-12
  let point: Vec2 = hit
  if (endpoint) {
    const bAtHit: Vec2 = { x: aAtHit.x + ab.x, y: aAtHit.y + ab.y }
    const dA = Math.hypot(hit.x - aAtHit.x, hit.y - aAtHit.y)
    const dB = Math.hypot(hit.x - bAtHit.x, hit.y - bAtHit.y)
    const hitTol = 1e-9 * sceneScale
    if (dA <= hitTol) point = { x: aAtHit.x, y: aAtHit.y }
    else if (dB <= hitTol) point = { x: bAtHit.x, y: bAtHit.y }
    else return null
  }

  return {
    t: ss,
    point,
    normal,
    tangent: false,
    endpoint,
    collinear: false,
    indeterminateNormal: false,
    w: { ...w },
  }
}

/**
 * World-frame reflection off a moving paddle: reflect the RELATIVE velocity
 * about the contact normal and add the paddle velocity back:
 *   v' = v - 2 ((v - w) · n) n
 */
export function reflectMoving(v: Vec2, w: Vec2, n: Vec2): Vec2 {
  const vrx = v.x - w.x
  const vry = v.y - w.y
  const d = vrx * n.x + vry * n.y
  return { x: v.x - 2 * d * n.x, y: v.y - 2 * d * n.y }
}
