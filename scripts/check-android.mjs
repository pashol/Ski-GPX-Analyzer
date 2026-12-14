import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = 'android/app/src/main';
const manifest = readFileSync(`${main}/AndroidManifest.xml`, 'utf8');
for (const permission of ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION', 'WAKE_LOCK']) {
  assert.ok(manifest.includes(`android.permission.${permission}"`), `Missing permission: ${permission}`);
}
assert.match(manifest, /<service\b(?=[^>]*\.AndroidForegroundService")(?=[^>]*android:foregroundServiceType="location")[^>]*>/);
assert.match(readFileSync(`${main}/res/drawable/ic_notification.xml`, 'utf8'), /<vector\b/);
console.log('Recording permissions, location service and notification icon present');
