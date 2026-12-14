import React, { createContext, useContext, useState, useRef, useCallback, useEffect } from 'react';
import { Geolocation, Position } from '@capacitor/geolocation';
import { ForegroundService, ServiceType } from '@capawesome-team/capacitor-android-foreground-service';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { TrackPoint, GPXData, calculateStatsAndRuns, formatDuration } from '../utils/gpxParser';
import { generateGPX } from '../utils/gpxWriter';
import { saveGPXFile } from '../platform/fileSaver';
import { requestLocationPermissions } from '../platform/permissions';
import { recordingRepository as repo, RecordingSnapshot, SavedRecording } from '../platform/recordingRepository';
import { reverseGeocode } from '../utils/reverseGeocode';
import { getNetworkStatus } from '../platform/networkMonitor';


export type RecoveryResult = { status: 'resumed'; sessionId: string } | { status: 'unavailable' }
  | { status: 'failed'; message: string };
export type StopRecordingResult =
  | { status: 'saved'; data: GPXData; saved: SavedRecording; exportStatus: 'exported' | 'failed' | 'not-attempted' }
  | { status: 'save-failed'; data: GPXData; message: string }
  | { status: 'empty' } | { status: 'busy' };

interface RecordingState {
  isRecording: boolean;
  points: TrackPoint[];
  startTime: Date | null;
  elapsedSeconds: number;
  liveData: GPXData | null;
  locationName: string | null;
  error: string | null;
  gpsAccuracy: number | null;
  pointCount: number;
}

interface RecordingContextValue extends RecordingState {
  startRecording: () => Promise<boolean>;
  stopRecording: () => Promise<StopRecordingResult>;
  retrySaveRecording: () => Promise<StopRecordingResult>;
  pendingFinalization: boolean;
  busy: boolean;
  stopResult: StopRecordingResult | null;
  discardRecording: () => Promise<void>;
  checkForRecovery: () => Promise<boolean>;
  recoverRecording: () => Promise<RecoveryResult>;
  clearRecovery: () => Promise<void>;
  quarantineInvalid: () => Promise<void>;
}

const RecordingContext = createContext<RecordingContextValue | null>(null);

const AUTOSAVE_INTERVAL = 60000; // 60 seconds
const STATS_UPDATE_INTERVAL = 5000; // 5 seconds
const NOTIFICATION_UPDATE_INTERVAL = 5000; // 5 seconds
const GPS_MIN_INTERVAL = 1000; // 1 second minimum between points
const GPS_ACCURACY_THRESHOLD = 50; // 50 meters max accuracy
const SIGNAL_LOSS_THRESHOLD = 30000; // 30 seconds
const LOW_BATTERY_THRESHOLD = 0.10; // 10%
const CRITICAL_BATTERY_THRESHOLD = 0.05; // 5%
const MIN_STORAGE_MB = 50; // 50MB minimum
const NOTIFICATION_ID = 1;

// Battery API type declaration
interface BatteryManager extends EventTarget {
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
  level: number;
  onchargingchange: ((this: BatteryManager, ev: Event) => any) | null;
  onchargingtimechange: ((this: BatteryManager, ev: Event) => any) | null;
  ondischargingtimechange: ((this: BatteryManager, ev: Event) => any) | null;
  onlevelchange: ((this: BatteryManager, ev: Event) => any) | null;
  addEventListener<K extends keyof BatteryManagerEventMap>(type: K, listener: (this: BatteryManager, ev: BatteryManagerEventMap[K]) => any, useCapture?: boolean): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, useCapture?: boolean): void;
  removeEventListener<K extends keyof BatteryManagerEventMap>(type: K, listener: (this: BatteryManager, ev: BatteryManagerEventMap[K]) => any, useCapture?: boolean): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, useCapture?: boolean): void;
}

interface BatteryManagerEventMap {
  chargingchange: Event;
  chargingtimechange: Event;
  dischargingtimechange: Event;
  levelchange: Event;
}

declare global {
  interface Navigator {
    getBattery(): Promise<BatteryManager>;
  }
}

export function RecordingProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<RecordingState>({
    isRecording: false,
    points: [],
    startTime: null,
    elapsedSeconds: 0,
    liveData: null,
    locationName: null,
    error: null,
    gpsAccuracy: null,
    pointCount: 0,
  });

  const pointsRef = useRef<TrackPoint[]>([]);
  const watchIdRef = useRef<string | null>(null);
  const elapsedIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const statsIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const autosaveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const notificationIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastLocationTimeRef = useRef<number>(0);
  const hasGoodFirstPointRef = useRef(false);
  const batteryRef = useRef<BatteryManager | null>(null);

  const session = useRef<RecordingSnapshot | null>(null);
  const epoch = useRef(0);
  const accepting = useRef(false);
  const transitioning = useRef(false);
  const [busy, setBusy] = useState(false);
  const [stopResult, setStopResult] = useState<StopRecordingResult | null>(null);
  const stopRecordingRef = useRef<() => Promise<StopRecordingResult>>(async () => ({ status: 'empty' }));
  const transition = (value: boolean) => {
    transitioning.current = value;
    setBusy(value);
  };
  const stateRef = useRef<RecordingState>(state);

  // Keep stateRef synchronized with current state
  stateRef.current = state;

  const isNative = Capacitor.isNativePlatform();

  const updateLiveStats = useCallback(() => {
    if (pointsRef.current.length === 0) return;

    const { stats, runs } = calculateStatsAndRuns(pointsRef.current);
    const liveData: GPXData = {
      name: stateRef.current.locationName || 'Recording',
      // L3: snapshot to avoid consumer mutation hazards
      points: [...pointsRef.current],
      stats,
      runs,
    };

    setState(prev => ({
      ...prev,
      liveData,
      pointCount: pointsRef.current.length,
    }));
  }, []);

  const updateNotification = useCallback(async () => {
    if (!isNative || !watchIdRef.current) return;

    try {
      // Calculate elapsed time using stateRef to avoid stale closure
      const elapsedSeconds = stateRef.current.startTime
        ? Math.floor((Date.now() - stateRef.current.startTime.getTime()) / 1000)
        : 0;

      const duration = formatDuration(elapsedSeconds);

      // M2: Read stats from liveData (already computed by updateLiveStats) instead of
      //     calling calculateStatsAndRuns again — avoids double CPU work every 5s.
      let body = duration;
      const liveData = stateRef.current.liveData;
      if (liveData && pointsRef.current.length > 0) {
        const distance = (liveData.stats.skiDistance / 1000).toFixed(1);
        const runs = liveData.stats.runCount;
        body = `${duration} • ${runs} runs • ${distance} km`;
      } else if (pointsRef.current.length === 0) {
        body = `${duration} • Acquiring GPS...`;
      } else {
        body = duration;
      }

      await ForegroundService.updateForegroundService({
        id: NOTIFICATION_ID,
        title: '🎿 Recording Active',
        body,
        smallIcon: 'ic_notification',
        notificationChannelId: 'ski-recording',
        serviceType: ServiceType.Location,
      });
    } catch (error) {
      console.error('Failed to update notification:', error instanceof Error ? error.message : String(error));
    }
  }, [isNative]);

  const handlePosition = useCallback((position: Position | null) => {
    if (!position) return;


    if (!accepting.current) return;
    const { latitude, longitude, altitude, accuracy } = position.coords;
    const timestamp = position.timestamp;

    // M3: Filter out points with null/zero/poor accuracy
    // accuracy=0 means "unknown" on many chipsets, not "perfect"
    if (accuracy == null || accuracy === 0 || accuracy > GPS_ACCURACY_THRESHOLD) {
      return;
    }

    // L1: Use position.timestamp for time-proximity check (handles batched GPS delivery)
    if (timestamp - lastLocationTimeRef.current < GPS_MIN_INTERVAL) {
      return;
    }
    lastLocationTimeRef.current = timestamp;

    // M4: Avoid injecting sea-level (0m) when altitude is null — use previous point's ele
    const prevEle = pointsRef.current.length > 0 ? pointsRef.current[pointsRef.current.length - 1].ele : null;
    const ele = altitude != null ? altitude : (prevEle ?? 0);

    const point: TrackPoint = {
      lat: latitude,
      lon: longitude,
      ele,
      time: new Date(timestamp),
      accuracy,
      gpsSpeed: position.coords.speed != null && position.coords.speed >= 0 ? position.coords.speed * 3.6 : undefined,
    };

    pointsRef.current.push(point);

    // Try to get location name from first good point (only if online)
    if (!hasGoodFirstPointRef.current && accuracy < 20) {
      hasGoodFirstPointRef.current = true;
      const token = epoch.current;
      if (getNetworkStatus() && localStorage.getItem('approximate-place') === 'yes') {
        reverseGeocode(Number(latitude.toFixed(2)), Number(longitude.toFixed(2))).then(name => {
          if (name && token === epoch.current && session.current) {
            session.current.locationName = name;
            setState(prev => ({ ...prev, locationName: name }));
          }
        }).catch(error => {
          console.log('Geocoding failed (offline or error):', error instanceof Error ? error.message : String(error));
        });
      }
    }

    setState(prev => ({
      ...prev,
      gpsAccuracy: accuracy,
      pointCount: pointsRef.current.length,
    }));
  }, []);


  const autoSave = useCallback(async () => {
    const snapshot = session.current;
    if (!accepting.current || !snapshot?.points.length) return;
    const token = epoch.current;
    try {
      await repo.saveCheckpoint(snapshot);
    } catch {
      if (epoch.current === token) setState(prev => ({ ...prev, error: 'checkpoint' }));
    }
  }, []);

  useEffect(() => {
    if (!isNative) return;
    let mounted = true;
    let unregister: (() => Promise<void>) | undefined;
    void CapacitorApp.addListener('appStateChange', async ({ isActive }) => {
      if (mounted && !isActive) await autoSave();
    }).then(handle => {
      if (!mounted) return handle.remove();
      unregister = () => handle.remove();
    }).catch(console.warn);
    return () => {
      mounted = false;
      void unregister?.().catch(console.warn);
    };
  }, [autoSave, isNative]);

  const handleBatteryChange = useCallback(async () => {
    if (!batteryRef.current) return;

    const level = batteryRef.current.level;

    // L5: Ignore battery warnings when charging
    if (batteryRef.current.charging) return;

    if (level <= CRITICAL_BATTERY_THRESHOLD && watchIdRef.current) {
      // Critical battery - stop and save (only if recording)
      setState(prev => ({ ...prev, error: 'Critical battery - stopping recording' }));
      await stopRecordingRef.current();
    } else if (level <= LOW_BATTERY_THRESHOLD && watchIdRef.current) {
      // Low battery - warn and auto-save (only if recording)
      setState(prev => ({ ...prev, error: 'Low battery - saving progress' }));
      await autoSave();
    }
  }, [autoSave]);

  const setupBatteryMonitoring = useCallback(async () => {
    // M7: Battery setup must NOT propagate errors — it's non-essential
    if (!('getBattery' in navigator)) return;
    try {
      const battery = await navigator.getBattery();
      batteryRef.current = battery;
      battery.addEventListener('levelchange', handleBatteryChange);
    } catch (error) {
      console.warn('[RecordingContext] Battery API unavailable:', error instanceof Error ? error.message : String(error));
    }
  }, [handleBatteryChange]);

  const checkStorage = async (): Promise<boolean> => {
    // L4: On native platform the WebView quota doesn't reflect ExternalStorage —
    //     skip the estimate check; rely on write errors at save time instead.
    if (isNative) return true;
    if (!navigator.storage || !navigator.storage.estimate) return true;

    try {
      const estimate = await navigator.storage.estimate();
      const availableMB = ((estimate.quota || 0) - (estimate.usage || 0)) / (1024 * 1024);

      if (availableMB < MIN_STORAGE_MB) {
        setState(prev => ({ ...prev, error: `Low storage: ${availableMB.toFixed(0)}MB available` }));
        return false;
      }
      return true;
    } catch (error) {
      console.error('Storage check failed:', error instanceof Error ? error.message : String(error));
      return true;
    }
  };


  const release = async () => {
    accepting.current = false;
    epoch.current++;
    for (const timer of [elapsedIntervalRef, statsIntervalRef, autosaveIntervalRef, notificationIntervalRef]) {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    }
    batteryRef.current?.removeEventListener('levelchange', handleBatteryChange);
    batteryRef.current = null;
    const id = watchIdRef.current;
    watchIdRef.current = null;
    if (id) await Geolocation.clearWatch({ id }).catch(console.warn);
    if (isNative) await ForegroundService.stopForegroundService().catch(console.warn);
  };

  const checkForRecovery = useCallback(async () => {
    const result = await repo.loadRecovery();
    setState(prev => ({ ...prev, error: result.status === 'unreadable' ? result.reason
      : ['invalid-data', 'read-error'].includes(prev.error ?? '') ? null : prev.error }));
    return result.status === 'available';
  }, []);

  const begin = async (resume: boolean): Promise<RecoveryResult> => {
    if (transitioning.current || session.current) return { status: 'unavailable' };
    transition(true);
    const token = ++epoch.current;
    try {
      const recovery = await repo.loadRecovery();
      if (recovery.status === 'unreadable') throw Error(recovery.reason);
      if (resume && recovery.status !== 'available') return { status: 'unavailable' };
      if (!resume && recovery.status === 'available') throw Error('recovery');
      const snapshot: RecordingSnapshot = recovery.status === 'available' ? recovery.checkpoint : {
        sessionId: crypto.randomUUID(), startTime: new Date(), phase: 'recording', points: [], locationName: null,
      };
      if (snapshot.phase === 'pending-finalization') {
        session.current = snapshot;
        pointsRef.current = snapshot.points;
        setStopResult({ status: 'save-failed', data: analyze(snapshot), message: 'saveFailed' });
        return { status: 'unavailable' };
      }
      if (!await checkStorage()) return { status: 'failed', message: 'storage' };
      if (await requestLocationPermissions() === 'denied') throw Error('permissionDenied');
      if (isNative) {
        await ForegroundService.createNotificationChannel({
          id: 'ski-recording', name: 'GPS Recording', importance: 2,
        }).catch(console.warn);
          await ForegroundService.startForegroundService({
            id: NOTIFICATION_ID,
            title: '🎿 Recording Active',
            body: 'Acquiring GPS signal...',
            smallIcon: 'ic_notification',
            notificationChannelId: 'ski-recording',
            serviceType: ServiceType.Location,
          });

      }
      session.current = snapshot;
      pointsRef.current = snapshot.points;
      lastLocationTimeRef.current = snapshot.points[snapshot.points.length - 1]?.time.getTime() ?? 0;
      hasGoodFirstPointRef.current = !!snapshot.locationName;
      accepting.current = true;
      setStopResult(null);
      setState(prev => ({ ...prev, error: null, gpsAccuracy: null }));
      let startupError = false;
      watchIdRef.current = await Geolocation.watchPosition(
        { enableHighAccuracy: true, timeout: 10000, interval: 1000, minimumUpdateInterval: 1000 },
        (position, error) => {
          if (token !== epoch.current || !accepting.current) return;
          if (error) {
            startupError = true;
            setState(prev => ({ ...prev, error: 'GPS unavailable' }));
          }
          else handlePosition(position);
        }
      );
      await setupBatteryMonitoring();
      if (startupError) throw Error('GPS unavailable');
      const elapsed = () => Math.max(0, Math.floor((Date.now() - snapshot.startTime.getTime()) / 1000));
      setState(prev => ({ ...prev, isRecording: true, points: snapshot.points, pointCount: snapshot.points.length,
        startTime: snapshot.startTime, locationName: snapshot.locationName, elapsedSeconds: elapsed(), liveData: null }));
      elapsedIntervalRef.current = setInterval(() => setState(prev => ({ ...prev, elapsedSeconds: elapsed() })), 1000);
      statsIntervalRef.current = setInterval(updateLiveStats, STATS_UPDATE_INTERVAL);
      notificationIntervalRef.current = setInterval(updateNotification, NOTIFICATION_UPDATE_INTERVAL);
      autosaveIntervalRef.current = setInterval(autoSave, AUTOSAVE_INTERVAL);
      updateLiveStats();
      return { status: 'resumed', sessionId: snapshot.sessionId };
    } catch (error) {
      await release();
      session.current = null;
      pointsRef.current = [];
      const message = error instanceof Error ? error.message : 'startFailed';
      setState(prev => ({ ...prev, isRecording: false, error: message }));
      return { status: 'failed', message };
    } finally {
      transition(false);
    }
  };
  const startRecording = async () => (await begin(false)).status === 'resumed';
  const recoverRecording = () => begin(true);

  function analyze(snapshot: RecordingSnapshot): GPXData {
    const points = snapshot.points.map(point => ({ ...point }));
    return { name: snapshot.locationName || snapshot.startTime.toISOString(), points, ...calculateStatsAndRuns(points) };
  }

  function reset() {
    session.current = null;
    pointsRef.current = [];
    setState({ isRecording: false, points: [], pointCount: 0, elapsedSeconds: 0, gpsAccuracy: null,
      startTime: null, liveData: null, error: null, locationName: null });
  }

  const finish = async (retry: boolean): Promise<StopRecordingResult> => {
    const snapshot = session.current;
    if (transitioning.current || !snapshot || retry !== (snapshot.phase === 'pending-finalization')) return { status: 'busy' };
    transition(true);
    snapshot.phase = 'pending-finalization';
    setState(prev => ({ ...prev, isRecording: false }));
    try {
      if (!retry) await release();
      if (!snapshot.points.length) {
        reset();
        setStopResult({ status: 'empty' });
        return { status: 'empty' };
      }
      let saved: SavedRecording;
      try {
        saved = await repo.finalize(snapshot);
      } catch (error) {
        await repo.saveCheckpoint(snapshot).catch(console.warn);
        const failed = { status: 'save-failed' as const, data: analyze(snapshot), message: String(error) };
        setStopResult(failed);
        return failed;
      }
      let exportStatus: 'exported' | 'failed' = 'exported';
      try {
        const fileName = `${snapshot.startTime.toISOString().replace(/[:.]/g, '-')}_${snapshot.sessionId}.gpx`;
        await saveGPXFile(generateGPX(snapshot.points, snapshot.locationName || snapshot.sessionId), fileName);
      } catch { exportStatus = 'failed'; }
      const result = { status: 'saved' as const, data: analyze(snapshot), saved, exportStatus };
      reset();
      setStopResult(result);
      return result;
    } finally { transition(false); }
  };
  const stopRecording = () => finish(false);
  const retrySaveRecording = () => finish(true);
  stopRecordingRef.current = stopRecording;

  const discardRecording = async () => {
    if (transitioning.current) return;
    transition(true);
    try {
      const snapshot = session.current;
      if (!snapshot) return;
      await release();
      await repo.clearRecovery(snapshot.sessionId);
      reset();
      setStopResult(null);
    } catch {
      setState(prev => ({ ...prev, isRecording: false, error: 'checkpoint' }));
      if (session.current) {
        session.current.phase = 'pending-finalization';
        setStopResult({ status: 'save-failed', data: analyze(session.current), message: 'checkpoint' });
      }
    } finally { transition(false); }
  };
  const clearRecovery = async () => {
    if (transitioning.current || session.current) return;
    transition(true);
    try {
      const result = await repo.loadRecovery();
      if (result.status === 'unreadable') throw Error('unreadable');
      if (result.status === 'available') await repo.clearRecovery(result.checkpoint.sessionId);
    } finally { transition(false); }
  };

  // H1: Signal loss detection — use stateRef.current.error inside callback to avoid
  //     stale closure + prevent interval teardown/recreation on every error change.
  useEffect(() => {
    if (!state.isRecording) return;

    const checkSignal = setInterval(() => {
      const timeSinceLastLocation = Date.now() - lastLocationTimeRef.current;
      if (timeSinceLastLocation > SIGNAL_LOSS_THRESHOLD) {
        setState(prev => ({ ...prev, error: 'GPS signal lost' }));
      } else if (stateRef.current.error === 'GPS signal lost') {
        // Only clear the error if it's specifically the GPS signal lost error
        setState(prev => ({ ...prev, error: null }));
      }
    }, 5000);

    return () => clearInterval(checkSignal);
  // Only depend on isRecording — not on state.error, which previously caused
  // the interval to reset on every error change (stale closure / missed detections).
  }, [state.isRecording]); // eslint-disable-line react-hooks/exhaustive-deps

  const value: RecordingContextValue = {
    ...state,
    busy, stopResult, retrySaveRecording, pendingFinalization: stopResult?.status === 'save-failed',
    startRecording,
    stopRecording,
    discardRecording,
    checkForRecovery,
    recoverRecording,
    clearRecovery,
    quarantineInvalid: repo.quarantineInvalid,
  };

  return (
    <RecordingContext.Provider value={value}>
      {children}
    </RecordingContext.Provider>
  );
}

export function useRecording() {
  const context = useContext(RecordingContext);
  if (!context) {
    throw new Error('useRecording must be used within a RecordingProvider');
  }
  return context;
}
