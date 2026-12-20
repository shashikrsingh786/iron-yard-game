import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PLAYER_CROUCH_HALF_HEIGHT,
  PLAYER_STANDING_HALF_HEIGHT,
  WEAPONS,
  computeWeaponDamage,
  type PlayerInputPacket
} from '@wobble/shared';
import { PhysicsWorld, ensureRapierInitialized } from '../src/physics/PhysicsWorld.js';

test('Weapon damage falls off with distance while preserving headshots', () => {
  assert.equal(computeWeaponDamage('rifle', 'body', 4), WEAPONS.rifle.bodyDamage);
  assert.equal(computeWeaponDamage('rifle', 'head', 4), WEAPONS.rifle.headDamage);
  assert.equal(computeWeaponDamage('sidearm', 'body', 3), WEAPONS.sidearm.bodyDamage);
  assert.equal(computeWeaponDamage('sidearm', 'head', 3), WEAPONS.sidearm.headDamage);

  for (const weapon of ['rifle', 'sidearm'] as const) {
    let lastBody = Infinity;
    let lastHead = Infinity;
    for (const distance of [0, 5, 10, 16, 24, 36, 55, 90, 130]) {
      const body = computeWeaponDamage(weapon, 'body', distance);
      const head = computeWeaponDamage(weapon, 'head', distance);
      assert.ok(body <= lastBody, `${weapon} body damage rose at ${distance}m`);
      assert.ok(head <= lastHead, `${weapon} head damage fell at ${distance}m`);
      assert.ok(head >= body, `${weapon} headshot should never be weaker than body at ${distance}m`);
      assert.ok(body >= 1 && head >= 1);
      lastBody = body;
      lastHead = head;
    }
  }

  // Long-range rifle shots are clearly weaker than close-range ones.
  const near = computeWeaponDamage('rifle', 'body', 10);
  const mid = computeWeaponDamage('rifle', 'body', 40);
  const far = computeWeaponDamage('rifle', 'body', 90);
  assert.ok(mid < near, 'mid-range rifle damage should be lower than close-range');
  assert.ok(far < mid, 'long-range rifle damage should be lower than mid-range');
  assert.equal(far, Math.round(WEAPONS.rifle.bodyDamage * WEAPONS.rifle.minDamageMultiplier));
});

test('Crouch reshapes the capsule, lowers the eye, and reload uses reserve ammo', async () => {
  await ensureRapierInitialized();
  const physics = new PhysicsWorld();
  const player = physics.addPlayer('p1', 'alpha', 0, 6.0, 10, 0);
  const input: PlayerInputPacket = {
    seq: 1,
    moveX: 0,
    moveZ: 0,
    yaw: 0,
    pitch: 0,
    jump: false,
    sprint: false,
    crouch: false,
    ads: false,
    weapon: 'rifle',
    reload: false
  };

  let now = 10_000;
  const tick = (dt = 1 / 60) => {
    physics.applyPlayerInput(player, input, dt, now);
    physics.step(dt);
    now += dt * 1000;
  };

  tick();
  tick();
  const standCenterY = player.body.translation().y;
  const standEyeY = physics.getEyePosition(player).y;
  assert.equal(player.crouch, false);
  assert.ok(Math.abs(player.collider.halfHeight() - PLAYER_STANDING_HALF_HEIGHT) < 1e-4);

  input.crouch = true;
  for (let i = 0; i < 11; i++) tick();
  const crouchCenterY = player.body.translation().y;
  const crouchEyeY = physics.getEyePosition(player).y;
  assert.equal(player.crouch, true, 'holding Ctrl should crouch');
  assert.ok(Math.abs(player.collider.halfHeight() - PLAYER_CROUCH_HALF_HEIGHT) < 1e-4);
  assert.ok(
    Math.abs(standCenterY - crouchCenterY - (PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT)) < 0.04,
    'capsule centre should drop by the half-height difference, keeping feet planted'
  );
  assert.ok(standEyeY - crouchEyeY > 0.5, 'crouched eye height should be clearly lower');

  input.crouch = false;
  for (let i = 0; i < 11; i++) tick();
  assert.equal(player.crouch, false, 'releasing Ctrl in open space should stand up');
  assert.ok(Math.abs(player.collider.halfHeight() - PLAYER_STANDING_HALF_HEIGHT) < 1e-4);
  assert.ok(Math.abs(physics.getEyePosition(player).y - crouchEyeY - 0.54) < 0.04);

  // Emptying the magazine auto-starts a reload; after reloadMs the rounds move from reserve.
  player.ammo.rifle = 0;
  tick();
  assert.ok(player.reloadingUntil > now, 'empty weapon should enter reload');
  const interruptStart = player.reloadingUntil;
  // Advancing time inside the reload must not restart the timer.
  now += 500;
  tick();
  assert.equal(player.reloadingUntil, interruptStart);
  now = interruptStart + 1;
  tick();
  assert.equal(player.ammo.rifle, WEAPONS.rifle.magSize);
  assert.equal(player.reserve.rifle, WEAPONS.rifle.reserveAmmo - WEAPONS.rifle.magSize);
  assert.equal(player.reloadingUntil, 0);
  assert.ok(Number.isFinite(player.reserve.rifle), 'reserve ammo is finite');
});
