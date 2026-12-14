import { analyze } from './skiAnalysis';

export interface TrackPoint {
  lat: number;
  lon: number;
  ele: number;
  time: Date;
  speed?: number;
  gpsSpeed?: number; // km/h
  segmentStart?: boolean;
  accuracy?: number;
  distance?: number;
  cumulativeDistance?: number;
  slope?: number;
  isDescending?: boolean;
  heartRate?: number;
}

export interface GPXData {
  name: string;
  points: TrackPoint[];
  stats: GPXStats;
  runs: Run[];
}

export interface GPXStats {
  totalDistance: number;
  skiDistance: number;
  totalAscent: number;
  totalDescent: number;
  skiVertical: number;
  maxSpeed: number;
  avgSpeed: number;
  avgSkiSpeed: number;
  movingSpeed?: number;
  activityTimes?: { movingTime: number; stationaryTime: number; ascentTime: number; descentTime: number };
  maxAltitude: number;
  minAltitude: number;
  elevationDelta: number;
  duration: number;
  avgSlope: number;
  maxSlope: number;
  runCount: number;
  startTime: Date;
  endTime: Date;
  avgHeartRate?: number;
  maxHeartRate?: number;
}

export interface Run {
  id: number;
  startIndex: number;
  endIndex: number;
  distance: number;
  verticalDrop: number;
  avgSpeed: number;
  maxSpeed: number;
  duration: number;
  startElevation: number;
  endElevation: number;
  avgSlope: number;
  startTime: Date;
  endTime: Date;
  avgHeartRate?: number;
  maxHeartRate?: number;
}

// Calculate stats and runs from track points - used by both GPX and FIT parsers
export function calculateStatsAndRuns(points: TrackPoint[]): { stats: GPXStats; runs: Run[] } {
  return analyze(points, haversineDistance);
}

export function detectRuns(points: TrackPoint[]): Run[] {
  return analyze(points.map(point => ({ ...point })), haversineDistance, true).runs;
}

export function parseGPX(content: string): GPXData {
  const parser = new DOMParser();
  const doc = parser.parseFromString(content, 'application/xml');

  const nameEl = doc.querySelector('trk > name') || doc.querySelector('name');
  const name = nameEl?.textContent || 'Unnamed Track';

  const trkpts = doc.querySelectorAll('trkpt');
  const points: TrackPoint[] = [];

  let previousSegment: Element | null = null;
  trkpts.forEach((pt) => {
    const lat = parseFloat(pt.getAttribute('lat') || '0');
    const lon = parseFloat(pt.getAttribute('lon') || '0');
    const eleEl = pt.querySelector('ele');
    const timeEl = pt.querySelector('time');

    const ele = eleEl ? parseFloat(eleEl.textContent || '0') : 0;
    const time = timeEl ? new Date(timeEl.textContent || '') : new Date();

    // Parse heart rate from GPX extensions (Garmin and other formats)
    let heartRate: number | undefined;
    const hrEl = pt.querySelector('extensions hr') ||
                 pt.querySelector('extensions heartrate') ||
                 pt.querySelector('extensions gpxtpx\\:hr') ||
                 pt.querySelector('extensions ns3\\:hr');
    if (hrEl && hrEl.textContent) {
      heartRate = parseInt(hrEl.textContent, 10);
      if (isNaN(heartRate) || heartRate <= 0) heartRate = undefined;
    }

    // Parse GPS-reported speed from extensions (m/s, convert to km/h)
    let gpsSpeed: number | undefined;
    const speedEl = pt.getElementsByTagNameNS('*', 'speed')[0];
    if (speedEl && speedEl.textContent) {
      const s = parseFloat(speedEl.textContent) * 3.6;
      if (Number.isFinite(s) && s >= 0) gpsSpeed = s;
    }

    // Parse GPS accuracy from extensions
    let accuracy: number | undefined;
    const accEl = pt.getElementsByTagNameNS('*', 'accuracy')[0];
    if (accEl && accEl.textContent) {
      const a = parseFloat(accEl.textContent);
      if (!isNaN(a) && a > 0) accuracy = a;
    }

    const segmentStart = points.length > 0 && previousSegment !== pt.parentElement;
    previousSegment = pt.parentElement;
    points.push({ lat, lon, ele, time, heartRate, gpsSpeed, accuracy, segmentStart });
  });

  // Use shared stats calculation
  const { stats, runs } = calculateStatsAndRuns(points);

  return { name, points, stats, runs };
}

export function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // Earth's radius in meters
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function toRad(deg: number): number {
  return deg * (Math.PI / 180);
}

/** Safe Math.min for large arrays (avoids stack overflow from spread operator) */
export function arrayMin(arr: number[]): number {
  let min = Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] < min) min = arr[i];
  }
  return min;
}

/** Safe Math.max for large arrays (avoids stack overflow from spread operator) */
export function arrayMax(arr: number[]): number {
  let max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > max) max = arr[i];
  }
  return max;
}

export function formatDuration(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function formatDurationLong(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hrs > 0) {
    return `${hrs}h ${mins}m ${secs}s`;
  } else if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

export function metersToFeet(m: number): number {
  return m * 3.28084;
}

export function metersToMiles(m: number): number {
  return m / 1609.344;
}

export function kmhToMph(kmh: number): number {
  return kmh * 0.621371;
}

export const EMPTY_GPX_DATA: GPXData = {
  name: 'Ready to record',
  points: [],
  stats: {
    totalDistance: 0,
    skiDistance: 0,
    totalAscent: 0,
    totalDescent: 0,
    skiVertical: 0,
    maxSpeed: 0,
    avgSpeed: 0,
    avgSkiSpeed: 0,
    maxAltitude: 0,
    minAltitude: 0,
    elevationDelta: 0,
    duration: 0,
    avgSlope: 0,
    maxSlope: 0,
    runCount: 0,
    startTime: new Date(),
    endTime: new Date(),
  },
  runs: [],
};
