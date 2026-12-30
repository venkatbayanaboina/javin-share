import assert from 'node:assert/strict';
import { it } from 'node:test';
import { config } from '../../src/config.ts';
import { PinGuard } from '../../src/session/pin-guard.ts';

it('limits guesses over all addresses together', () => {
  const guard = new PinGuard();
  for (let i = 0; i < config.pin.maxAttemptsTotal; i++) {
    assert.equal(guard.waitMs(`10.0.0.${i}`), 0);
    guard.failed(`10.0.0.${i}`);
  }
  assert.ok(guard.waitMs('10.0.1.1') > 0);
});

it('forgets failures after a correct PIN and after the lockout', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const guard = new PinGuard();
  for (let i = 1; i < config.pin.maxAttempts; i++) guard.failed('a');
  guard.succeeded('a');
  guard.failed('a');
  assert.equal(guard.waitMs('a'), 0);

  for (let i = 0; i < config.pin.maxAttempts; i++) guard.failed('b');
  assert.equal(guard.waitMs('b'), config.pin.lockoutMs);
  t.mock.timers.tick(config.pin.lockoutMs);
  assert.equal(guard.waitMs('b'), 0);
});
