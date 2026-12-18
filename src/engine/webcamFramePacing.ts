import type { WebcamFpsLimit } from '../types/live2d.ts';

export const WEBCAM_FPS_LIMIT_OPTIONS: readonly WebcamFpsLimit[] = [0, 30, 60];

export function normalizeWebcamFpsLimit(value: unknown): WebcamFpsLimit {
  return value === 30 || value === 60 ? value : 0;
}

export interface WebcamFramePacer {
  limitFps: WebcamFpsLimit;
  /** Accumulated time budget toward the next allowed webcam step. */
  creditMs: number;
  lastAtMs: number;
}

export function createWebcamFramePacer(): WebcamFramePacer {
  return { limitFps: 0, creditMs: 0, lastAtMs: -1 };
}

/**
 * Decides whether the current animation tick should run while a local webcam
 * FPS cap is active. Uses a credit accumulator so high-refresh displays
 * (120/144Hz) average to the selected cap while a 60Hz display keeps every
 * frame instead of losing half of them to timestamp rounding.
 */
export function shouldPaceWebcamFrame(
  pacer: WebcamFramePacer,
  nowMs: number,
  rawLimit: WebcamFpsLimit | number
): boolean {
  const limit = normalizeWebcamFpsLimit(rawLimit);
  if (limit === 0) {
    pacer.limitFps = 0;
    pacer.creditMs = 0;
    pacer.lastAtMs = -1;
    return true;
  }
  const intervalMs = 1000 / limit;
  if (pacer.limitFps !== limit || pacer.lastAtMs < 0 || nowMs < pacer.lastAtMs) {
    pacer.limitFps = limit;
    pacer.creditMs = 0;
    pacer.lastAtMs = nowMs;
    return true;
  }
  // Clamp the elapsed delta so a stall (hidden tab, blocked main thread) cannot
  // accumulate credits for a burst of catch-up frames.
  const elapsedMs = Math.min(Math.max(nowMs - pacer.lastAtMs, 0), intervalMs);
  pacer.lastAtMs = nowMs;
  pacer.creditMs += elapsedMs;
  if (pacer.creditMs + 0.5 < intervalMs) return false;
  pacer.creditMs = Math.min(pacer.creditMs - intervalMs, intervalMs);
  return true;
}
