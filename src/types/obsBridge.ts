import {
  PARAM_DEFINITIONS,
  createDefaultParams,
  type FaceTrackingConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type PhysicsExternalForce,
} from './live2d.ts';
import type { StageCast } from '../stage/cast.ts';
import type { WornAccessory } from '../accessories/userAccessories.ts';

export const OBS_WS_PATH = '/ws/obs-mirror';
export const OBS_STATUS_PATH = '/api/obs/status';

/** Studio sends idle heartbeats at this cadence so OBS knows the tab is alive. */
export const OBS_FRAME_HEARTBEAT_MS = 300;

/** OBS falls back to direct iPhone / idle if no Studio frame arrives within this window. */
export const OBS_MIRROR_STALE_MS = 1200;

/**
 * An OBS source that steps its own physics starts from rest after a pause this long between
 * mirrored frames, unless it renders that slowly all the time.
 */
export const OBS_LOCAL_PHYSICS_GAP_MS = 250;

/** Max size for converting a local `blob:` worn accessory into an inline data URL for OBS. */
export const MAX_OBS_ACCESSORY_DATA_URL_BYTES = 2 * 1024 * 1024;

export const OBS_PARAM_ORDER: readonly ParamId[] = PARAM_DEFINITIONS.map((def) => def.id);
const PARAM_DEFAULTS_BY_INDEX: readonly number[] = PARAM_DEFINITIONS.map((def) => def.defaultValue);

export interface ObsFramingView {
  zoom: number;
  panX: number;
  panY: number;
}

export interface ObsPartStateMap {
  [partId: string]: {
    visible: boolean;
    opacity: number;
  };
}

export interface ObsStageSnapshot {
  characterId: string;
  packageRepos?: string[];
  activeExpressionId: string;
  partStates?: ObsPartStateMap;
  exprPartOverrides?: Record<string, boolean>;
  physicsConfig: PhysicsConfig;
  trackingConfig: FaceTrackingConfig;
  stageCast: StageCast;
  wornAccessories: WornAccessory[];
  head9AxisEnabled?: boolean;
  view: ObsFramingView;
  updatedAt: number;
}

export interface ObsLiveFrame {
  /** Quantized post-physics ParamValues in OBS_PARAM_ORDER. */
  params: number[];
  /**
   * Optional pre-physics control values in OBS_PARAM_ORDER, attached only when
   * multi-character stage guests are active so guests run independent physics.
   */
  control?: number[];
  allowAutoBlink?: boolean;
  lookAtCursor?: boolean;
  /** Timestamp of Studio's last physics reset. An OBS source with local physics resets once per new value. */
  physicsResetSeq?: number;
  /** Device gravity / shake Studio fed its own physics this frame (gyro mode), for OBS local physics. */
  externalForce?: PhysicsExternalForce;
  ts: number;
}

export interface ObsBridgeStatus {
  available: boolean;
  studioCount: number;
  obsCount: number;
  /** True when this Studio connection is the active primary mirror source. */
  isPrimary?: boolean;
}

export type ObsBridgeRole = 'studio' | 'obs';

export type ObsBridgeMessage =
  | { type: 'obs:status'; status: ObsBridgeStatus }
  | { type: 'studio:connection'; connected: boolean }
  | { type: 'state:sync'; state: ObsStageSnapshot }
  | { type: 'frame:params'; frame: ObsLiveFrame };

export type ObsDriverTier =
  | 'studio-mirror'
  | 'iphone-direct'
  | 'explicit-local'
  | 'idle-hold';

export interface ObsDriverTierInput {
  studioConnected: boolean;
  lastStudioFrameAgeMs: number;
  staleThresholdMs?: number;
  iphoneReceiving: boolean;
  explicitWebcam: boolean;
  explicitDemo: boolean;
}

export const UNAVAILABLE_OBS_STATUS: ObsBridgeStatus = {
  available: false,
  studioCount: 0,
  obsCount: 0,
};

/**
 * Encodes a ParamValues map into a compact quantized numeric array in `OBS_PARAM_ORDER`.
 * Pass an optional `out` array to reuse storage in hot animation loops.
 */
export function encodeParamValues(params: ParamValues, out?: number[]): number[] {
  const len = OBS_PARAM_ORDER.length;
  const target = out ?? new Array<number>(len);
  target.length = len;
  for (let i = 0; i < len; i++) {
    const raw = params[OBS_PARAM_ORDER[i]];
    const safe = Number.isFinite(raw) ? raw : PARAM_DEFAULTS_BY_INDEX[i];
    target[i] = Math.round(safe * 10000) / 10000;
  }
  return target;
}

/**
 * Decodes a compact numeric array produced by `encodeParamValues` back into a `ParamValues` map.
 * Missing or non-finite entries safely fall back to parameter defaults.
 */
export function decodeParamValues(
  values: readonly number[],
  target?: ParamValues
): ParamValues {
  const out = target ?? createDefaultParams();
  const len = OBS_PARAM_ORDER.length;
  for (let i = 0; i < len; i++) {
    const raw = i < values.length ? values[i] : NaN;
    out[OBS_PARAM_ORDER[i]] = Number.isFinite(raw) ? raw : PARAM_DEFAULTS_BY_INDEX[i];
  }
  return out;
}

/**
 * Fast comparison between two encoded parameter arrays so Studio can skip redundant
 * high-frequency broadcasts when the avatar is stationary.
 */
export function paramsArrayChanged(
  prev: readonly number[] | null,
  next: readonly number[],
  epsilon = 1e-4
): boolean {
  if (!prev || prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (Math.abs(prev[i] - next[i]) > epsilon) return true;
  }
  return false;
}

/**
 * Determines whether an OBS browser source URL should lock its framing instead of
 * following Studio's live zoom / pan updates.
 *
 * - Explicit `lockView=1|true` locks framing.
 * - Explicit `lockView=0|false` follows Studio framing.
 * - Otherwise, legacy URLs with explicit finite `zoom`, `panX`, or `panY` stay locked
 *   for backward compatibility, while bare `?obs=1` follows Studio framing live.
 */
export function resolveObsViewLock(search: string): boolean {
  const sp = new URLSearchParams(search);
  const lockParam = sp.get('lockView');
  if (lockParam === '1' || lockParam === 'true') return true;
  if (lockParam === '0' || lockParam === 'false') return false;
  for (const key of ['zoom', 'panX', 'panY']) {
    const raw = sp.get(key);
    if (raw !== null && raw.trim() !== '' && Number.isFinite(Number(raw))) {
      return true;
    }
  }
  return false;
}

/**
 * `?physics=local` makes an OBS source step hair, cloth and bust physics itself, at its own frame
 * rate, from the mirrored pose. Face, blink and breath still follow Studio exactly.
 */
export function resolveObsLocalPhysics(search: string): boolean {
  return new URLSearchParams(search).get('physics') === 'local';
}

/** Breath, glow pulse and blink are already in the mirrored pose, so local physics must not redo them. */
export function toMirrorPhysicsConfig(config: PhysicsConfig): PhysicsConfig {
  return { ...config, breathEnabled: false, ledPulse: false, autoBlink: false };
}

/**
 * Force for one local physics step. A mirrored frame is held until Studio sends the next one, and
 * its shake impulse must push only once: while the frame is held, only gravity still applies.
 */
export function resolveMirrorExternalForce(
  force: PhysicsExternalForce | undefined,
  freshFrame: boolean,
  out: PhysicsExternalForce
): PhysicsExternalForce | undefined {
  if (!force) return undefined;
  if (freshFrame) return force;
  out.gravityX = force.gravityX;
  out.gravityY = force.gravityY;
  out.impulseX = 0;
  out.impulseY = 0;
  return out;
}

export interface MirrorPhysicsResetInput {
  /** The previous rendered frame was a mirrored Studio frame. */
  wasMirroring: boolean;
  /** Time since the previous mirrored frame was stepped. */
  frameGapMs: number;
  /** The gap before that one. A source that always renders this slowly is not paused. */
  prevFrameGapMs: number;
  /** `physicsResetSeq` of the current frame. */
  resetSeq: number | undefined;
  /** Highest `physicsResetSeq` already acted on. */
  appliedResetSeq: number;
}

/**
 * Local physics starts from rest when Studio reset its own, when mirroring starts or resumes, and
 * after a pause (hidden source, stalled tab): the pose may have jumped, and integrating the jump
 * would fling the hair.
 */
export function shouldResetMirrorPhysics(input: MirrorPhysicsResetInput): boolean {
  if (!input.wasMirroring) return true;
  const paused =
    !(input.frameGapMs <= OBS_LOCAL_PHYSICS_GAP_MS) && !(input.frameGapMs <= input.prevFrameGapMs * 2);
  if (paused) return true;
  return Number.isFinite(input.resetSeq) && (input.resetSeq as number) > input.appliedResetSeq;
}

export interface BuildObsUrlInput {
  origin: string;
  pathname: string;
  characterId: string;
  lockView?: boolean;
  view?: ObsFramingView;
}

/**
 * Builds the transparent OBS Browser Source URL.
 * - Default (`lockView` omitted / false) -> `?obs=1&char=<id>` (controlled live by Studio Follow/Lock View)
 * - Explicit `lockView: true` with `view` -> `?obs=1&char=<id>&lockView=1&zoom=...&panX=...&panY=...`
 */
export function buildObsTransparentUrl(input: BuildObsUrlInput): string {
  const base = `${input.origin}${input.pathname}`;
  const params = new URLSearchParams();
  params.set('obs', '1');
  if (input.characterId) {
    params.set('char', input.characterId);
  }
  if (input.lockView && input.view) {
    params.set('lockView', '1');
    params.set('zoom', input.view.zoom.toFixed(2));
    params.set('panX', input.view.panX.toFixed(2));
    params.set('panY', input.view.panY.toFixed(2));
  }
  return `${base}?${params.toString()}`;
}

/**
 * 4-tier driver priority for `?obs=1`:
 * 1. `studio-mirror`: Main Studio tab is connected and recently pushed a live frame.
 * 2. `iphone-direct`: Studio is offline/stalled, but the local iPhone UDP bridge is receiving.
 * 3. `explicit-local`: Standalone URL explicitly asked for webcam or demo mode.
 * 4. `idle-hold`: Hold last synced pose with natural breathing & auto-blink.
 */
export function resolveObsDriverTier(input: ObsDriverTierInput): ObsDriverTier {
  const threshold = input.staleThresholdMs ?? OBS_MIRROR_STALE_MS;
  if (input.studioConnected && input.lastStudioFrameAgeMs <= threshold) {
    return 'studio-mirror';
  }
  if (input.iphoneReceiving) {
    return 'iphone-direct';
  }
  if (input.explicitWebcam || input.explicitDemo) {
    return 'explicit-local';
  }
  return 'idle-hold';
}
