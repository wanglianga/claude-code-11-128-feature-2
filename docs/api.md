# 内部 API 说明

本项目仅为浏览器前端，不暴露 HTTP API，因此**不提供 OpenAPI/Swagger 文档**（约束要求：仅当项目类型为“后端”时提供）。作为参考，下列是前端内部的关键接口（TypeScript）：

## 物理引擎（src/physics）

```ts
// 创建一局（冻结桌面副本）
function startShot(opts: { level: Level; emitter?: EmitterSettings; options?: Partial<EngineOptions> }): StartShotResult

// 从冻结桌面重开
function restartShot(session: ShotSession, options?: Partial<EngineOptions>): StartShotResult

// 固定物理步长推进一次
function stepSession(session: ShotSession): { contact: ContactRecord | null; undetermined: UndeterminedInfo | null }

// 引擎层：任意 dt（秒）推进；接触在精确时刻解析
function advanceBy(engine: Engine, dt: number): AdvanceResult

// 精确求交查询（宽相 -> 精确求交），返回最近接触或未定信息
function findNextContact(table: Table, state: SimState, index: BroadPhaseIndex): NextContactResult

// 运动挡板：查询覆盖区间枚举、时刻姿态/速度、挡板系求交与世界系反射
function intervalsOver(seg: SegmentEntity, start: number, end: number): MotionInterval[]
function segmentAtTime(seg: SegmentEntity, t: number): { a: Vec2; b: Vec2 }
function segmentVelocityAt(seg: SegmentEntity, t: number): Vec2          // 关键时刻取右侧速度
function rayMovingSegment(origin, vel, aLo, ab, w, span): MovingRayHit | null
function reflectMoving(v: Vec2, w: Vec2, n: Vec2): Vec2                  // v - 2((v-w)·n)n
function validateMotion(seg: SegmentEntity): string | null

// 发射校验（实体内/边界拒绝；出口内/边界直接成功）
function validateLaunch(table: Table, pos: Vec2, vel: Vec2): { ok: boolean; errors: string[]; startsInExit: boolean }

// 存档 / 恢复
function makeSave(session: ShotSession, label: string, createdAt: number): SaveRecord
function restoreSession(save: SaveRecord, phase: PlayPhase): ShotSession

// 宽相对比
function compareBroadPhases(level: Level, options?: Partial<EngineOptions>): ComparisonReport
```

## IndexedDB（src/storage）

```ts
loadProject(): Promise<Project | null>
storeProject(project: Project): Promise<void>
loadSaves(): Promise<SaveRecord[]>
putSave(save: SaveRecord): Promise<void>
getSave(id: string): Promise<SaveRecord | null>
deleteSave(id: string): Promise<void>
exportAll(): Promise<{ project: Project | null; saves: SaveRecord[] }>
```

## 数据格式摘要

- `Level`: `{ id, name, version, tag: 'direct'|'bank'|'dense', description, table, emitter }`
- `Table`: `{ width, height, exit: { center, radius }, obstacles: (Segment|Disc)[] }`
  - `Segment`: `{ id, kind: 'segment', a: {x,y}, b: {x,y}, motion?: { keyframes: MotionKeyframe[] } }`
  - `MotionKeyframe`: `{ time: number, a: {x,y}, b: {x,y} }`，时刻严格递增、各帧 `b-a` 相同（平移不旋转）；首帧与基准 a/b 一致
  - `Disc`: `{ id, kind: 'disc', center: {x,y}, radius }`
- `EmitterSettings`: `{ x, y, angleDeg, speed }`
- `SimState`: `{ time, pos, vel, status, contacts[], nextContactIndex, undetermined, stats, skipEntityId, skipAtTime, skipWindow, startedInExit, limitReason }`
- `ContactRecord`: `{ index, time, entityId, entityKind, entityName, point, normal, incoming, outgoing, tangent, success, exactTests, broadPhaseCandidates }`
- `SaveRecord`: `{ id, createdAt, label, levelId, levelName, levelVersion, table, emitter, state, options, snapshotFrozen }`
