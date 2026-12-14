import { vi } from 'vitest';

// Define ServiceType enum locally to avoid import issues
export enum ServiceType {
  Location = 'location',
  DataSync = 'dataSync',
  MediaPlayback = 'mediaPlayback',
  PhoneCall = 'phoneCall',
  VideoCall = 'videoCall',
}

export interface ForegroundServiceOptions {
  id: number;
  title: string;
  body: string;
  smallIcon?: string;
  serviceType: ServiceType;
}

export class ForegroundServiceMock {
  async createNotificationChannel() {}
  isRunning = false;
  currentOptions: ForegroundServiceOptions | null = null;
  permissionGranted = true;

  async startForegroundService(options: ForegroundServiceOptions): Promise<void> {
    this.isRunning = true;
    this.currentOptions = options;
  }

  async stopForegroundService(): Promise<void> {
    this.isRunning = false;
    this.currentOptions = null;
  }

  async updateForegroundService(options: ForegroundServiceOptions): Promise<void> {
    this.currentOptions = options;
  }

  async checkPermissions(): Promise<{ display: 'granted' | 'denied' | 'prompt' }> {
    return { display: this.permissionGranted ? 'granted' : 'denied' };
  }

  async requestPermissions(): Promise<{ display: 'granted' | 'denied' | 'prompt' }> {
    return { display: this.permissionGranted ? 'granted' : 'denied' };
  }

  reset() {
    this.isRunning = false;
    this.currentOptions = null;
    this.permissionGranted = true;
  }
}

export const foregroundServiceMock = new ForegroundServiceMock();

vi.mock('@capawesome-team/capacitor-android-foreground-service', () => ({
  ForegroundService: foregroundServiceMock,
  ServiceType: {
    Location: 'location',
    DataSync: 'dataSync',
    MediaPlayback: 'mediaPlayback',
    PhoneCall: 'phoneCall',
    VideoCall: 'videoCall',
  },
}));
