import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { Capacitor } from '@capacitor/core';
import { initNetworkMonitor } from './networkMonitor';

let startup: Promise<void> | undefined;
export function initNativeApp() {
  return startup ??= initialize().finally(() => { startup = undefined; });
}

async function initialize() {
  const tasks = Capacitor.isNativePlatform() ? [
    () => StatusBar.setStyle({ style: Style.Dark }),
    () => StatusBar.setBackgroundColor({ color: '#1a1a2e' }),
    initNetworkMonitor,
    () => SplashScreen.hide(),
  ] : [initNetworkMonitor];
  for (const task of tasks) {
    try { await task(); } catch (error) {
      console.error('Native initialization error:', error instanceof Error ? error.message : String(error));
    }
  }
}
