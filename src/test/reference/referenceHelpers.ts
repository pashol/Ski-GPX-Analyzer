import { parseGPX, type GPXData, type TrackPoint } from '../../utils/gpxParser';

export function timestamp(value: unknown): number {
  if (typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const day = new Date(value.slice(0, 10));
  return Number.isFinite(+day) && day.toISOString().startsWith(value.slice(0, 10))
    ? Date.parse(value) : NaN;
}

export function distribution(seconds: number[]) {
  seconds.sort((a, b) => a - b);
  const n = seconds.length;
  return {
    minimum: seconds[0] ?? null,
    median: n ? (seconds[Math.floor((n - 1) / 2)] + seconds[Math.floor(n / 2)]) / 2 : null,
    p95: seconds[Math.ceil(n * 0.95) - 1] ?? null,
    maximum: seconds[n - 1] ?? null,
  };
}

const children = (el: Element, name: string) =>
  Array.from(el.childNodes).filter((node): node is Element =>
    node instanceof Element && node.localName === name);

function numeric(value: string, limit = Infinity) {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim()) &&
    Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;
}

export function inspectRawGPX(xml: string) {
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  if (root.localName !== 'gpx' || root.querySelector('parsererror')) throw Error('Invalid GPX XML');
  const tracks = children(root, 'trk');
  const segments = tracks.flatMap(track => children(track, 'trkseg'));
  const intervals: number[] = [];
  const raw = {
    creator: root.getAttribute('creator'), trackCount: tracks.length, segmentCount: segments.length,
    segmentSizes: [] as number[], pointCount: root.getElementsByTagNameNS('*', 'trkpt').length,
    missingCoordinateCount: 0, invalidCoordinateCount: 0, missingElevationCount: 0,
    invalidElevationCount: 0, missingTimeCount: 0, invalidTimeCount: 0,
    duplicateTimeCount: 0, reversedTimeCount: 0, sourceSpeedCount: 0, sourceAccuracyCount: 0,
    firstValidPointTime: null as string | null, lastValidPointTime: null as string | null,
    gapsOver30Seconds: 0, gapsOver120Seconds: 0,
  };
  for (const segment of segments) {
    let previous = NaN;
    const points = children(segment, 'trkpt');
    raw.segmentSizes.push(points.length);
    for (const p of points) {
      const lat = p.getAttribute('lat');
      const lon = p.getAttribute('lon');
      if (lat === null || lon === null) raw.missingCoordinateCount++;
      else if (!numeric(lat, 90) || !numeric(lon, 180)) raw.invalidCoordinateCount++;
      const ele = children(p, 'ele')[0];
      if (!ele) raw.missingElevationCount++;
      else if (!numeric(ele.textContent ?? '')) raw.invalidElevationCount++;
      if (p.getElementsByTagNameNS('*', 'speed').length) raw.sourceSpeedCount++;
      if (p.getElementsByTagNameNS('*', 'accuracy').length) raw.sourceAccuracyCount++;
      const time = children(p, 'time')[0];
      const current = timestamp(time?.textContent?.trim());
      if (!time) raw.missingTimeCount++;
      else if (!Number.isFinite(current)) raw.invalidTimeCount++;
      else {
        raw.lastValidPointTime = new Date(current).toISOString();
        raw.firstValidPointTime ??= raw.lastValidPointTime;
        const dt = (current - previous) / 1000;
        if (dt === 0) raw.duplicateTimeCount++;
        if (dt < 0) raw.reversedTimeCount++;
        if (dt > 0) intervals.push(dt);
        if (dt > 30) raw.gapsOver30Seconds++;
        if (dt > 120) raw.gapsOver120Seconds++;
      }
      previous = current;
    }
  }
  return { ...raw, intervalSeconds: distribution(intervals) };
}

export type RawInventory = ReturnType<typeof inspectRawGPX>;

export function freshPoints(points: readonly TrackPoint[]): TrackPoint[] {
  return points.map(({ lat, lon, ele, time, gpsSpeed, accuracy, heartRate }) =>
    ({ lat, lon, ele, time: new Date(+time), gpsSpeed, accuracy, heartRate }));
}

export function readTimedGPXSegments(xml: string, raw = inspectRawGPX(xml), data = parseGPX(xml)) {
  if (raw.missingCoordinateCount || raw.invalidCoordinateCount || raw.missingElevationCount ||
      raw.invalidElevationCount || raw.missingTimeCount || raw.invalidTimeCount ||
      raw.duplicateTimeCount || raw.reversedTimeCount) throw Error('Incomplete or invalid source fields');
  if (!raw.pointCount || raw.pointCount !== data.points.length ||
      raw.segmentSizes.reduce((a, b) => a + b, 0) !== raw.pointCount) throw Error('Segment count mismatch');
  let offset = 0;
  return raw.segmentSizes.map(size => {
    const points = data.points.slice(offset, offset + size);
    offset += size;
    return freshPoints(points);
  });
}

export function decimateByTime(segments: readonly (readonly TrackPoint[])[], seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw Error('Expected a positive interval');
  return segments.map(segment => {
    const selected: TrackPoint[] = [];
    let last = -Infinity;
    segment.forEach((p, i) => {
      const t = +p.time;
      if (!Number.isFinite(t) || (i && t <= +segment[i - 1].time)) throw Error('Invalid segment times');
      if (!i || t - last >= seconds * 1000 || i === segment.length - 1) {
        selected.push(p);
        last = t;
      }
    });
    return freshPoints(selected);
  });
}

export function summarizeAnalysis({ stats, runs }: Pick<GPXData, 'stats' | 'runs'>) {
  const totals = {
    totalDistanceM: stats.totalDistance, skiDistanceM: stats.skiDistance,
    totalAscentM: stats.totalAscent, totalDescentM: stats.totalDescent,
    skiVerticalM: stats.skiVertical, maxSpeedKmh: stats.maxSpeed, avgSpeedKmh: stats.avgSpeed,
    durationSeconds: stats.duration, runCount: stats.runCount,
  };
  for (const [key, value] of Object.entries(totals)) {
    if (!Number.isFinite(value) || value < 0) throw Error(`Invalid metric: ${key}`);
  }
  return {
    ...totals,
    runs: runs.map(({ startIndex, endIndex, startTime, endTime }) =>
      ({ startIndex, endIndex, startTime: startTime.toISOString(), endTime: endTime.toISOString() })),
  };
}

export type MetricSummary = ReturnType<typeof summarizeAnalysis>;
