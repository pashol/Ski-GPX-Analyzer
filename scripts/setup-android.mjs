import { constants, copyFileSync, readFileSync, writeFileSync } from 'node:fs';

// Called only after `cap add android` succeeds, never on sync of a customized project.
const main = 'android/app/src/main';
const path = `${main}/AndroidManifest.xml`;
const manifest = readFileSync(path, 'utf8');
if (!manifest.includes('</application>') || !manifest.includes('</manifest>') ||
    manifest.includes('AndroidForegroundService') || manifest.includes('ACCESS_FINE_LOCATION')) {
  throw new Error('Expected a fresh Capacitor manifest. Check Android recording configuration manually.');
}

const service = `    <service
            android:name="io.capawesome.capacitorjs.plugins.foregroundservice.AndroidForegroundService"
            android:foregroundServiceType="location"
            android:exported="false" />
    </application>`;
const permissions = `    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
</manifest>`;

copyFileSync('scripts/ic_notification.xml', `${main}/res/drawable/ic_notification.xml`, constants.COPYFILE_EXCL);
writeFileSync(path, manifest.replace('</application>', service).replace('</manifest>', permissions));
