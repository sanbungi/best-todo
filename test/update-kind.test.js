import test from 'node:test';
import assert from 'node:assert/strict';
import { updateKind } from '../electron/update-kind.js';

test('selects NSIS on Windows', () => {
  assert.equal(updateKind({ platform: 'win32' }), 'nsis');
});

test('selects AppImage only when its location is writable', () => {
  assert.equal(
    updateKind({ platform: 'linux', appImage: '/opt/BestToDo.AppImage', appImageWritable: true }),
    'appimage',
  );
  assert.equal(
    updateKind({ platform: 'linux', appImage: '/opt/BestToDo.AppImage', appImageWritable: false }),
    null,
  );
});

test('selects deb only when graphical privilege escalation is available', () => {
  assert.equal(
    updateKind({ platform: 'linux', packageType: 'deb', hasGraphicalSudo: true }),
    'deb',
  );
  assert.equal(
    updateKind({ platform: 'linux', packageType: 'deb', hasGraphicalSudo: false }),
    null,
  );
});

test('returns null for unsupported packages and platforms', () => {
  assert.equal(updateKind({ platform: 'linux', packageType: 'rpm', hasGraphicalSudo: true }), null);
  assert.equal(updateKind({ platform: 'darwin' }), null);
});
