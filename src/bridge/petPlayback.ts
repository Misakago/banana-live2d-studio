import { resolveExpressionPreset } from '../characters/expressions.ts';
import type { CharacterPack } from '../characters/types';
import type { ParamId, ParamValues } from '../types/live2d';

/** Immediate edits consume the latest target, even if no frame has run since the last sync. */
export function applyPetManualPatch(
  current: ParamValues,
  pending: ParamValues | null,
  patch: Partial<ParamValues>
): ParamValues {
  const pose = pending ?? current;
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === 'number' && Number.isFinite(value)) pose[key as ParamId] = value;
  }
  return pose;
}

export function switchPetCharacterPose(
  current: ParamValues,
  pending: ParamValues | null,
  previousPack: Pick<CharacterPack, 'expressions'>,
  nextPack: Pick<CharacterPack, 'expressions'>
): ParamValues {
  return applyPetManualPatch(current, pending, {
    ...resolveExpressionPreset('default', previousPack)?.params,
    ...resolveExpressionPreset('default', nextPack)?.params,
  });
}

/** Retarget the transition without changing the pose currently being interpolated. */
export function buildPetExpressionTarget(
  current: ParamValues,
  pending: ParamValues | null,
  params: Partial<ParamValues>
): ParamValues {
  return { ...(pending ?? current), ...params };
}
