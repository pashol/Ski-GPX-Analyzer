import { Network } from '@capacitor/network';
import { Capacitor } from '@capacitor/core';

let isOnline = true;
let listeners: Array<(online: boolean) => void> = [];

let startup: Promise<void> | undefined;
let remove: (() => Promise<void>) | undefined;
export function initNetworkMonitor() {
  return startup ??= register().catch(error => {
    startup = undefined;
    throw error;
  });
}

export async function disposeNetworkMonitor() {
  await startup;
  await remove?.();
  remove = undefined;
  startup = undefined;
}

async function register() {
  if (!Capacitor.isNativePlatform()) {
    // Use browser API on web
    isOnline = navigator.onLine;
    const online = () => notifyListeners(true);
    const offline = () => notifyListeners(false);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    remove = async () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
    return;
  }

  // Use Capacitor Network API on native
  const status = await Network.getStatus();
  isOnline = status.connected;

  const handle = await Network.addListener('networkStatusChange', status => notifyListeners(status.connected));
  remove = () => handle.remove();
}

export function getNetworkStatus(): boolean {
  return isOnline;
}

export function onNetworkChange(callback: (online: boolean) => void) {
  listeners.push(callback);
  return () => {
    listeners = listeners.filter(l => l !== callback);
  };
}

function notifyListeners(online: boolean) {
  isOnline = online;
  listeners.forEach(listener => listener(online));
}
