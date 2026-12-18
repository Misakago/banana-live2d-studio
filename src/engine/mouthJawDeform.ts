import type { PartRect } from '../types/live2d.ts';
import { isPartDrawnInMainPass } from './bangsPassPlan.ts';
import { evaluateAngleOpacity, type PartAngleOpacity } from './head9Axis.ts';
import { computeTonguePoutDamping } from './tongueOut.ts';

/**
 * Pure mouth open/pout blending, single-topology rounded-vowel (O/U) shaping,
 * and declarative jaw-mesh deformation helpers shared across `parseRigManifest`,
 * `expressionFrame`, and `Live2DWebGLRenderer`.
 */

export const MOUTH_OPEN_BLEND_START = 0.03;
export const MOUTH_OPEN_BLEND_END = 0.14;
export const MOUTH_POUT_BLEND_START = 0.36;
export const MOUTH_POUT_BLEND_END = 0.50;

export const DEFAULT_JAW_DROP_PX = 5.8;
export const JAW_FUNNEL_WEIGHT = 0.24;
export const JAW_LOWER_DOWN_WEIGHT = 2.4 / DEFAULT_JAW_DROP_PX;
export const JAW_SHRUG_WEIGHT = 2.2 / DEFAULT_JAW_DROP_PX;

export interface MouthPartVisibilityLike {
  readonly meta: {
    readonly visible: boolean;
    readonly opacity: number;
    readonly angleOpacity?: PartAngleOpacity;
    readonly clipBy?: string;
  };
}

/**
 * Declarative per-rig jaw deformation field in canvas pixels (`rig.json` `jawMesh`).
 * Drives `FACE_BASE`, `FACE_EXTRA`, and chin/neck shadow layers together.
 */
export interface RigJawMeshConfig {
  /** Maximum downward chin displacement (canvas px) at unit jaw drive. */
  readonly dropPx: number;
  /** Canvas Y coordinate where jaw displacement starts (`0` at/above `pivotY`). */
  readonly pivotY: number;
  /** Full horizontal influence width (canvas px) centered on `mouthCenter[0]`. */
  readonly width: number;
  /** Canvas Y coordinate of the chin bottom where displacement reaches full `dropPx`. */
  readonly bottomY: number;
}

const JAW_HOLD = 0.35;
const JAW_FADE_END = 1.6;

/** Shared rest-space samples for all layers. Always include the peak, even on a 4px jaw. */
export function jawMeshSamples(mesh: RigJawMeshConfig, centerX: number) {
  const span = mesh.bottomY - mesh.pivotY;
  const x = Array.from({ length: 11 }, (_, i) => centerX + (i - 5) * mesh.width / 10);
  const y = Array.from({ length: 6 }, (_, i) => mesh.pivotY + i * span / 5);
  for (let i = 0; i <= 5; i++) {
    y.push(mesh.bottomY + span * (JAW_HOLD + (JAW_FADE_END - JAW_HOLD) * i / 5));
  }
  return { x, y };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * How much of the cavity the pout replaces at this pose. Use the strongest visible
 * layer so a fading detail cannot uncover the cavity behind a still-opaque pout.
 * User opacity remains a layer control. Only the angle fade drives the crossfade.
 */
export function mouthPoutCoverage(
  mouthPoutParts: readonly MouthPartVisibilityLike[],
  angleX = 0,
  angleY = 0,
  active9Axis = true,
  canClip?: (id: string) => boolean
): number {
  let coverage = 0;
  for (let i = 0; i < mouthPoutParts.length; i++) {
    const { meta } = mouthPoutParts[i];
    if (meta.clipBy && canClip && !canClip(meta.clipBy)) continue;
    const fade = meta.angleOpacity ? evaluateAngleOpacity(meta.angleOpacity, angleX, angleY, active9Axis) : 1;
    if (!isPartDrawnInMainPass(meta.visible, meta.opacity * fade)) continue;
    if (fade === 1) return 1;
    coverage = Math.max(coverage, fade);
  }
  return coverage;
}

/**
 * Smooth closed-to-open mouth transition factor (`0` at rest `<= 0.03`, `1` at `>= 0.14`).
 *
 * Widening this from legacy `0.10..0.16` lowers the jawOpen at which the mouth starts to open
 * by ~1.6x (`0.0945 -> 0.0565` on webcam, `0.1160 -> 0.0732` on iPhone, after each tracker's own
 * deadzone), so idle jaw jitter drives more of the crossfade than before. Both thresholds still
 * sit above the tracker deadzones (`0.04` webcam / `0.055` iPhone), and `computeMouthOpenAlpha`
 * stays strictly `0` for every `mouthOpenY` the trackers emit at rest — see the deadzone
 * regression test. Raising `MOUTH_OPEN_BLEND_START` is the knob if jitter shows up in practice.
 */
export function computeMouthOpenAlpha(mouthOpen: number): number {
  return smoothstep01(MOUTH_OPEN_BLEND_START, MOUTH_OPEN_BLEND_END, clamp01(mouthOpen));
}

/**
 * Computes `fPoutBlend` for crossfading `MOUTH_CAVITY` -> `MOUTH_POUT`.
 * Strictly `0` when the rig has no visible `MOUTH_POUT` layer so U/O vowels never vanish.
 */
export function computeMouthPoutBlend(
  mouthPucker: number,
  mouthFunnel: number,
  tongueOut: number,
  hasVisibleMouthPout: boolean
): number {
  if (!hasVisibleMouthPout) return 0;
  const poutDriver = Math.max(clamp01(mouthPucker), clamp01(mouthFunnel));
  return (
    smoothstep01(MOUTH_POUT_BLEND_START, MOUTH_POUT_BLEND_END, poutDriver) *
    computeTonguePoutDamping(tongueOut)
  );
}

/**
 * Smooth rounded-vowel (O/U) shaping weight in `[0, 1]`.
 * Strictly `0` for REST/A/I/E (`max(funnel, pucker) <= 0.15`), ramping smoothly to `1` on O/U.
 */
export function computeRoundedVowelAmount(
  mouthFunnel: number, mouthPucker: number, fallbackWeight: number | boolean = 1
): number {
  const driver = Math.max(clamp01(mouthFunnel), clamp01(mouthPucker));
  return smoothstep01(0.15, 0.72, driver) * clamp01(Number(fallbackWeight));
}

/**
 * Computes effective horizontal open-mouth scale (`fMouthScaleX`).
 * An angle fade blends continuously between the original scale and the rounded
 * single-topology target. Boolean callers select the two endpoints.
 */
export function computeMouthScaleX(
  rawScaleX: number,
  mouthForm: number,
  mouthFunnel: number,
  mouthPucker: number,
  mouthPress: number,
  mouthShrug: number,
  mouthUpperUp: number,
  mouthLowerDown: number,
  fallbackWeight: number | boolean
): number {
  const safeRawX = Number.isFinite(rawScaleX) ? rawScaleX : 0.86;
  const roundness = computeRoundedVowelAmount(mouthFunnel, mouthPucker, fallbackWeight);
  if (roundness <= 0) return safeRawX;
  const form = Number.isFinite(mouthForm) ? clamp(mouthForm, -1, 1) : 0;
  const funnel = clamp01(mouthFunnel);
  const pucker = clamp01(mouthPucker);
  const press = clamp01(mouthPress);
  const shrug = clamp01(mouthShrug);
  const upperUp = clamp01(mouthUpperUp);
  const lowerDown = clamp01(mouthLowerDown);
  const roundedTargetX = Math.max(
    0.56,
    0.78 -
      pucker * 0.18 -
      funnel * 0.04 +
      form * 0.06 -
      press * 0.12 -
      shrug * 0.06 +
      upperUp * 0.05 +
      lowerDown * 0.04
  );
  return safeRawX + (roundedTargetX - safeRawX) * roundness;
}

/**
 * Computes effective vertical open-mouth scale (`fMouthScaleY`) while preserving
 * `computeFineMouthScaleY` bit-identically for rigs with a dedicated `mouth_pout`.
 */
export function computeRoundedMouthScaleY(
  baseScaleY: number,
  mouthFunnel: number,
  mouthPucker: number,
  fallbackWeight: number | boolean
): number {
  const safeBaseY = Number.isFinite(baseScaleY) ? baseScaleY : 0.24;
  const roundness = computeRoundedVowelAmount(mouthFunnel, mouthPucker, fallbackWeight);
  if (roundness <= 0) return safeBaseY;
  const funnel = clamp01(mouthFunnel);
  const pucker = clamp01(mouthPucker);
  return safeBaseY * (1 - roundness * (0.14 * funnel + 0.04 * pucker));
}

/**
 * Zero-GC per-vertex rounded-vowel contour shaping for single-topology open mouths.
 * Writes `[localScaleX, localScaleY, formLiftDamp]` into `out` (length >= 3):
 * - Gently widens the vertical midline (`v = 0.5`) and tapers top/bottom edges (`v = 0, 1`)
 *   with strictly positive horizontal scale (`dx/du > 0`).
 * - Gently tucks horizontal corners (`u = 0, 1`) toward the vertical midline so sharp corners
 *   round into a smooth O/U oval while keeping vertical derivative strictly positive (`dy/dv > 0`).
 * - Damps negative `mouthForm` corner droop during rounded vowels so corners do not pinch into a V.
 * Strictly `[scaleX, scaleY, 1]` whenever `roundness <= 0`.
 */
export function computeRoundedVowelLocalScales(
  scaleX: number,
  scaleY: number,
  mouthForm: number,
  u: number,
  v: number,
  roundness: number,
  out: Float64Array | [number, number, number]
): Float64Array | [number, number, number] {
  const r = clamp01(roundness);
  if (r <= 0) {
    out[0] = scaleX;
    out[1] = scaleY;
    out[2] = 1;
    return out;
  }
  const uc = 2 * clamp01(u) - 1;
  const vc = 2 * clamp01(v) - 1;
  const cornerFactor = uc * uc;
  const midBand = 1 - vc * vc;
  const form = Number.isFinite(mouthForm) ? clamp(mouthForm, -1, 1) : 0;

  out[0] = scaleX * (1 + r * 0.14 * (midBand - 0.5));
  out[1] = scaleY * (1 - r * 0.26 * cornerFactor);
  out[2] = form < 0 ? 1 - r * 0.72 : 1 - r * 0.35;
  return out;
}

/**
 * Safe corner-lift amplitude (px) for `mouthShapeInPlace` (`cornerLift = bezier(u) * (1 - 0.65*v)`).
 * Preserves the exact legacy `4.2px` amplitude everywhere except tiny mouths at extreme frown +
 * near-closed compression, where capping negative corner droop to `boundsHeight * localScaleY * 1.1`
 * guarantees `dy/dv > 0` (no upper/lower lip triangle fold-over).
 *
 * The earlier opening ramp reveals these compressed shapes even on rigs with a pout.
 */
export function computeSafeMouthCornerLiftPx(
  mouthForm: number,
  boundsHeight: number,
  localScaleY: number,
  formLiftDamp: number
): number {
  const base = 4.2 * formLiftDamp;
  if (mouthForm >= 0 || !Number.isFinite(boundsHeight) || boundsHeight <= 0) {
    return base;
  }
  const safeMax = Math.max(0, boundsHeight * Math.max(0, localScaleY) * 1.1);
  return base < safeMax ? base : safeMax;
}

/**
 * Normalized jaw drive scalar coupling mouth open, funnel (O/U), lower-lip drop, and lip shrug.
 * Strictly `0` at rest; matches legacy `5.8 / 2.4 / -2.2` weights when multiplied by `DEFAULT_JAW_DROP_PX`.
 */
export function computeJawDrive(
  mouthOpen: number,
  mouthFunnel: number,
  mouthLowerDown: number,
  mouthShrug: number
): number {
  const open = clamp01(mouthOpen);
  const funnel = clamp01(mouthFunnel);
  const lowerDown = clamp01(mouthLowerDown);
  const shrug = clamp01(mouthShrug);
  const raw =
    open +
    funnel * JAW_FUNNEL_WEIGHT +
    lowerDown * JAW_LOWER_DOWN_WEIGHT -
    shrug * JAW_SHRUG_WEIGHT;
  return raw === 0 ? 0 : clamp(raw, -0.45, 1.35);
}

/**
 * Computes the effective jaw displacement in pixels for a declarative `jawMesh`,
 * capped against the vertical span so upward shrug never folds/inverts mesh triangles.
 */
export function computeEffectiveJawMeshDropPx(
  jawMesh: RigJawMeshConfig,
  jawDrive: number,
  turn = 0
): number {
  if (!Number.isFinite(jawDrive) || jawDrive === 0 || jawMesh.dropPx <= 0) return 0;
  const span = Math.max(1, jawMesh.bottomY - jawMesh.pivotY);
  const raw = jawMesh.dropPx * jawDrive;
  // Max smoothstep derivative in [pivotY, bottomY] is 1.5 / span, and in the below-chin fade band
  // (length 1.25 * span) is 1.2 / span. Clamping to [-0.5 * span, 0.75 * span] guarantees dy'/dy > 0.
  const drop = clamp(raw, -span * 0.5, span * 0.75);
  // A narrow field shears under yaw/pitch. Its peak horizontal slope is
  // 3 * drop / width. Smoothly bound the turn-scaled slope to 1/2, keeping
  // full travel head-on and the same displacement on every attached layer.
  return drop / Math.hypot(1, 6 * drop * turn / jawMesh.width);
}

/**
 * Evaluates canvas-space vertical jaw displacement for a rest point `(x, y)` under a
 * declarative `jawMesh` centered horizontally on `centerX` (`manifest.mouthCenter[0]`).
 *
 * Shared across `FACE_BASE`, `FACE_EXTRA`, `faceRestToLiveInPlace`, and `NECK_SHADOW`
 * so lower-face layers and chin shadows move in exact lockstep with zero seam separation.
 */
export function evalJawMeshDeltaY(
  x: number,
  y: number,
  centerX: number,
  jawMesh: RigJawMeshConfig,
  effectiveDropPx: number
): number {
  if (
    !Number.isFinite(effectiveDropPx) ||
    effectiveDropPx === 0 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(centerX)
  ) {
    return 0;
  }
  if (y <= jawMesh.pivotY) return 0;

  const halfW = jawMesh.width * 0.5;
  if (halfW <= 0) return 0;
  const nx = Math.abs(x - centerX) / halfW;
  if (nx >= 1) return 0;
  const hx = smoothstep01(1, 0, nx);

  const span = Math.max(1, jawMesh.bottomY - jawMesh.pivotY);
  let vy: number;
  if (y <= jawMesh.bottomY) {
    vy = smoothstep01(0, 1, (y - jawMesh.pivotY) / span);
  } else {
    // Keep chin shadows / lower-face overlays just below bottomY locked to the chin,
    // then taper smoothly to zero further down the neck.
    const below = y - jawMesh.bottomY;
    const hold = span * JAW_HOLD;
    const fadeEnd = span * JAW_FADE_END;
    if (below <= hold) {
      vy = 1;
    } else if (below >= fadeEnd) {
      return 0;
    } else {
      vy = smoothstep01(fadeEnd, hold, below);
    }
  }
  return effectiveDropPx * vy * hx;
}

/**
 * Evaluates the default `faceWarpDy[13..14]` cubic Bezier jaw drop at canvas rest point `(x, y)`
 * relative to `face_base` bounds, used for `FACE_EXTRA` layers on rigs that omit `jawMesh`.
 *
 * Algebraically matches `evalCubicWarpDeltaInto(u, v, 0, [0..0, 0, jawDrop, jawDrop, 0])`
 * (`v^3 * 3 * u * (1 - u) * jawDrop`) at every point inside `faceBaseBounds`, and keeps
 * under-chin overlays just past the bottom edge smoothly attached.
 */
export function evalDefaultFaceExtraJawDeltaY(
  x: number,
  y: number,
  faceBaseBounds: PartRect,
  jawDropPx: number
): number {
  if (
    !Number.isFinite(jawDropPx) ||
    jawDropPx === 0 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(faceBaseBounds.x) ||
    !Number.isFinite(faceBaseBounds.y) ||
    !Number.isFinite(faceBaseBounds.w) ||
    !Number.isFinite(faceBaseBounds.h) ||
    faceBaseBounds.w <= 0 ||
    faceBaseBounds.h <= 0
  ) {
    return 0;
  }
  const u = (x - faceBaseBounds.x) / faceBaseBounds.w;
  if (u <= 0 || u >= 1) return 0;
  const v = (y - faceBaseBounds.y) / faceBaseBounds.h;
  if (v <= 0) return 0;

  let bv3: number;
  if (v <= 1) {
    bv3 = v * v * v;
  } else {
    const belowPx = y - (faceBaseBounds.y + faceBaseBounds.h);
    const holdPx = faceBaseBounds.h * 0.12;
    // Scale fade distance with |jawDropPx| so the below-chin taper stays strictly non-inverting
    // (dy'/dy >= 0.43 > 0) even on compact/chibi face_base bounds.
    const fadeLenPx = Math.max(faceBaseBounds.h * 0.45, Math.abs(jawDropPx) * 2.0);
    if (belowPx <= holdPx) {
      bv3 = 1;
    } else if (belowPx >= holdPx + fadeLenPx) {
      return 0;
    } else {
      bv3 = smoothstep01(holdPx + fadeLenPx, holdPx, belowPx);
    }
  }
  return bv3 * 3 * u * (1 - u) * jawDropPx;
}

/** Fingerprint fragment for `parseRigManifest`'s `contentHash` (`''` when omitted). */
export function fingerprintJawMesh(jawMesh: RigJawMeshConfig | undefined): string {
  if (!jawMesh) return '';
  return `jaw:${jawMesh.dropPx},${jawMesh.pivotY},${jawMesh.width},${jawMesh.bottomY}`;
}
