import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addGuest,
  applyCursorLook,
  applyLookShift,
  createSoloCast,
  isRemoteCharacterFromRepo,
  linkOnly,
  patchActor,
  removeGuest,
  removeGuestsFromRepo,
} from '../src/stage/castCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

test('Studio and pet cursor look preserve head roll, body angles and posed arms', () => {
  const pose = {
    ...createDefaultParams(), ParamAngleZ: -9,
    ParamBodyAngleX: 7, ParamBodyAngleY: -4, ParamBodyAngleZ: 3,
    ParamArmL: 0.4, ParamArmR: -0.2,
  };
  const frame = { ...pose };
  applyCursorLook(frame, 0.5, -0.5);
  assert.deepEqual(frame, {
    ...pose, ParamAngleX: 12, ParamAngleY: -9, ParamEyeBallX: 0.44, ParamEyeBallY: -0.375,
  });
  applyCursorLook(frame, 0, 0);
  assert.deepEqual(frame, pose);
});

test('applyLookShift turns the second actor toward the cursor without tilting the head or torso', () => {
  const cast = addGuest(createSoloCast(), 'langcore');
  const shift = cast.guests[0].offsetX;
  const frame = {
    ...createDefaultParams(), ParamAngleX: 4, ParamAngleY: 6, ParamAngleZ: 8, ParamEyeBallX: 0.1,
    ParamBodyAngleX: -7, ParamBodyAngleY: 3, ParamBodyAngleZ: -5,
  };
  const guest = { ...frame };
  applyLookShift(guest, shift);
  // The pointer is right of centre but to the left of the second actor.
  assert.ok(guest.ParamAngleX < 0 && guest.ParamEyeBallX < 0);
  assert.deepEqual(guest, {
    ...frame,
    ParamAngleX: frame.ParamAngleX - 24 * shift,
    ParamEyeBallX: frame.ParamEyeBallX - 0.88 * shift,
  });
});

test('isRemoteCharacterFromRepo matches exact repo namespace without prefix collisions', () => {
  const repoSpec = 'Misakago/langcore-live2d-package-template';
  const pinnedSpec = 'Misakago/langcore-live2d-package-template@v1.0.0';

  assert.equal(isRemoteCharacterFromRepo(`gh:${repoSpec}:octocat-langcore`, repoSpec), true);
  assert.equal(isRemoteCharacterFromRepo(`gh:${pinnedSpec}:octocat-langcore`, pinnedSpec), true);

  // Must not collide across refs, suffix repo names, built-in packs, or blank specs
  assert.equal(isRemoteCharacterFromRepo(`gh:${pinnedSpec}:octocat-langcore`, repoSpec), false);
  assert.equal(isRemoteCharacterFromRepo(`gh:${repoSpec}-extra:octocat-langcore`, repoSpec), false);
  assert.equal(isRemoteCharacterFromRepo('langcore', repoSpec), false);
  assert.equal(isRemoteCharacterFromRepo(`gh:${repoSpec}:octocat-langcore`, ''), false);
  assert.equal(isRemoteCharacterFromRepo(`gh:${repoSpec}:octocat-langcore`, '   '), false);
});

test('removeGuestsFromRepo returns solo cast when all guests belong to the unloaded repo', () => {
  const repoSpec = 'Misakago/langcore-live2d-package-template';
  const remoteId = `gh:${repoSpec}:octocat-langcore`;

  let cast = createSoloCast();
  cast = addGuest(cast, remoteId);
  cast = addGuest(cast, remoteId);
  assert.equal(cast.guests.length, 2);

  const cleaned = removeGuestsFromRepo(cast, repoSpec);
  assert.equal(cleaned.guests.length, 0);
  assert.equal(cleaned.main.offsetX, 0);
  assert.equal(cleaned.main.offsetY, 0);
  assert.equal(cleaned.main.scale, 1);
  assert.equal(cleaned.main.linked, true);
});

test('removeGuestsFromRepo preserves unrelated guests and re-arranges stage slots', () => {
  const unloadedRepo = 'Misakago/pkg-a';
  const keptRepo = 'Misakago/pkg-b@v2.0.0';

  let cast = createSoloCast();
  cast = addGuest(cast, `gh:${unloadedRepo}:oc-1`);
  cast = addGuest(cast, 'langcore');
  cast = addGuest(cast, `gh:${keptRepo}:oc-2`);
  cast = patchActor(cast, cast.guests[2].key, { mirror: true, front: true });
  assert.equal(cast.guests.length, 3);

  const cleaned = removeGuestsFromRepo(cast, `  ${unloadedRepo}  `);
  assert.deepEqual(
    cleaned.guests.map((g) => g.characterId),
    ['langcore', `gh:${keptRepo}:oc-2`]
  );
  // 3 actors total (main + 2 guests): arranged at [-0.6, 0, 0.6] with scale 0.92
  assert.equal(cleaned.main.offsetX, 0);
  assert.equal(cleaned.main.scale, 0.92);
  assert.deepEqual(
    cleaned.guests.map((g) => g.offsetX),
    [0.6, -0.6]
  );
  assert.equal(cleaned.guests[1].mirror, true);
  assert.equal(cleaned.guests[1].front, true);
});

test('removeGuestsFromRepo returns original cast reference when no guests match', () => {
  let cast = createSoloCast();
  cast = addGuest(cast, 'langcore');

  const unchanged = removeGuestsFromRepo(cast, 'Misakago/other-repo');
  assert.equal(unchanged, cast);

  const blankSpec = removeGuestsFromRepo(cast, '');
  assert.equal(blankSpec, cast);
});

test('removeGuestsFromRepo and removeGuest recover linked state when solo-linked guest is removed', () => {
  const repoSpec = 'Misakago/pkg-a';
  let cast = createSoloCast();
  cast = addGuest(cast, `gh:${repoSpec}:oc-1`);
  cast = addGuest(cast, 'langcore');

  // Solo-link only the remote guest so main and the other guest are unlinked
  const remoteGuestKey = cast.guests[0].key;
  const soloRemote = linkOnly(cast, remoteGuestKey);
  assert.equal(soloRemote.main.linked, false);
  assert.equal(soloRemote.guests[0].linked, true);
  assert.equal(soloRemote.guests[1].linked, false);

  const afterUnload = removeGuestsFromRepo(soloRemote, repoSpec);
  assert.equal(afterUnload.guests.length, 1);
  assert.equal(afterUnload.main.linked, true);
  assert.equal(afterUnload.guests[0].linked, true);

  const afterRemove = removeGuest(soloRemote, remoteGuestKey);
  assert.equal(afterRemove.guests.length, 1);
  assert.equal(afterRemove.main.linked, true);
  assert.equal(afterRemove.guests[0].linked, true);
});
