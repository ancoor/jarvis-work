import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alterRoleSql, provisionFromEnv, validAppPassword } from '../src/provision.ts';

const HEX = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

test('provisioning is off unless the shell supplies an admin URL', () => {
  assert.equal(provisionFromEnv({}), undefined);
  assert.deepEqual(provisionFromEnv({ JARVIS_PROVISION_ADMIN_URL: 'postgres://x', JARVIS_APP_PASSWORD: HEX }), { adminUrl: 'postgres://x', appPassword: HEX });
});

test('an admin URL without a usable app password is refused, not guessed', () => {
  assert.throws(() => provisionFromEnv({ JARVIS_PROVISION_ADMIN_URL: 'postgres://x' }), /JARVIS_APP_PASSWORD/);
  assert.throws(() => provisionFromEnv({ JARVIS_PROVISION_ADMIN_URL: 'postgres://x', JARVIS_APP_PASSWORD: 'short' }), /JARVIS_APP_PASSWORD/);
});

test('only plain hex can reach the ALTER ROLE statement', () => {
  assert.equal(alterRoleSql(HEX), `ALTER ROLE jarvis_app WITH LOGIN PASSWORD '${HEX}'`);
  for (const bad of ["x'; DROP TABLE users; --", 'ABCDEF0123456789ABCDEF', 'a'.repeat(15), 'a'.repeat(129), '', "a1b2c3d4e5f60718'"]) {
    assert.equal(validAppPassword(bad), false, bad);
    assert.throws(() => alterRoleSql(bad));
  }
});
