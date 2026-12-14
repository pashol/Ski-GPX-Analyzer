import type { GPXStats, Run, TrackPoint } from './gpxParser';

type Distance = (lat: number, lon: number, nextLat: number, nextLon: number) => number;

interface Sample {
  index: number;
  point: TrackPoint;
  seconds: number;
  metres: number;
  elevation: number;
  boundary: boolean;
}

function samplesFor(points: TrackPoint[], distance: Distance, precomputed: boolean) {
  const samples: Sample[] = [];
  let total = 0;
  let isolatedJump = false;
  for (const [index, point] of points.entries()) {
    const suppliedSpeed = precomputed && point.gpsSpeed === undefined ? point.speed : undefined;
    point.cumulativeDistance = total;
    point.distance = point.speed = 0;
    point.isDescending = false;
    point.slope = undefined;
    if (!(Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180 &&
      Number.isFinite(point.ele) && Number.isFinite(+point.time) && (point.accuracy ?? 0) <= 30)) {
      isolatedJump = false;
      continue;
    }

    const previous = samples[samples.length - 1];
    const prev = previous?.point;
    const dt = prev ? (+point.time - +prev.time) / 1000 : 0;
    const d = prev ? distance(prev.lat, prev.lon, point.lat, point.lon) : 0;
    // A two-fix file has no established sampling cadence. Preserve sparse tracks.
    const uphill = prev && point.ele - prev.ele > 5;
    const next = points[index + 1];
    if (prev && next && !point.segmentStart && !next.segmentStart && dt > 0 &&
        d * 3.6 / dt >= 150 && +next.time > +point.time && (next.accuracy ?? 0) <= 30) {
      const span = (+next.time - +prev.time) / 1000;
      if (span <= 10 && distance(prev.lat, prev.lon, next.lat, next.lon) * 3.6 / span < 150) {
        isolatedJump = previous.index === index - 1;
        continue;
      }
    }
    const continuous = previous && !point.segmentStart && (previous.index === index - 1 || isolatedJump) && dt > 0 &&
      dt <= (points.length === 2 ? 300 : 60) &&
      (suppliedSpeed ?? d * 3.6 / dt) < (uphill ? 65 : 150);
    isolatedJump = false;
    const metres = continuous ? d : 0;
    const seconds = continuous ? dt : 0;
    total += metres;
    point.distance = metres;
    point.cumulativeDistance = total;
    // Nearby fixes after a pause can belong to the same run, but never add travel.
    const boundary = !continuous && (point.segmentStart || !prev || d > 100 || Math.abs(point.ele - prev.ele) > 15 || dt <= 0);
    if (suppliedSpeed !== undefined) point.gpsSpeed = suppliedSpeed;
    samples.push({ index, point, metres, seconds, elevation: point.ele, boundary });
  }
  return samples;
}

function smooth(samples: Sample[], start: number, end: number) {
  // Reject brief altitude impulses without rounding off real summits on sparse tracks.
  for (let i = start + 1; i < end; i++) {
    const before = samples[i - 1];
    if (Math.abs(samples[i].elevation - before.elevation) <= 10) continue;
    for (let j = i + 1; j <= end; j++) {
      const after = samples[j];
      const span = +after.point.time - +before.point.time;
      if (span > 8000) break;
      const change = after.elevation - before.elevation;
      if (Math.abs(change) > 8) continue;
      for (let k = i; k < j; k++) {
        const fraction = (+samples[k].point.time - +before.point.time) / span;
        samples[k].elevation = before.elevation + fraction * change;
      }
      i = j;
      break;
    }
  }
  let left = start;
  let right = start;
  let speedStart = start;
  for (let i = start + 1; i <= end; i++) {
    const { point } = samples[i];
    const time = +point.time;
    while (speedStart < i - 1 && time - +samples[speedStart + 1].point.time >= 4000) speedStart++;
    const from = samples[speedStart].point;
    point.speed = point.gpsSpeed !== undefined && point.gpsSpeed >= 0 && point.gpsSpeed < 150
      ? point.gpsSpeed
      : (point.cumulativeDistance! - from.cumulativeDistance!) * 3600 / (time - +from.time);

    // Use a horizontal baseline on either side, bounded in time around stops.
    while (left < i - 1 && (point.cumulativeDistance! - samples[left + 1].point.cumulativeDistance! >= 25 ||
      time - +samples[left].point.time > 10000)) left++;
    right = Math.max(right, i);
    while (right < end && samples[right].point.cumulativeDistance! - point.cumulativeDistance! < 25 &&
      +samples[right + 1].point.time - time <= 10000) right++;
    const span = samples[right].point.cumulativeDistance! - samples[left].point.cumulativeDistance!;
    if (span >= 20) {
      point.slope = Math.atan2(samples[left].elevation - samples[right].elevation, span) * 180 / Math.PI;
      point.isDescending = point.slope > 0 && point.speed > 3;
    }
  }
}

function moving(s: Sample) {
  return s.seconds > 0 && s.metres / s.seconds >= 0.75 && s.point.gpsSpeed !== 0;
}

function heartRate(samples: Sample[]) {
  let sum = 0, count = 0, max = 0;
  for (const { point } of samples) {
    if (point.heartRate && point.heartRate > 0) {
      sum += point.heartRate;
      count++;
      max = Math.max(max, point.heartRate);
    }
  }
  return { avgHeartRate: count ? sum / count : undefined, maxHeartRate: max || undefined };
}

export function analyze(points: TrackPoint[], distance: Distance, precomputed = false): { stats: GPXStats; runs: Run[] } {
  const samples = samplesFor(points, distance, precomputed);
  const runs: Run[] = [];
  let totalAscent = 0, totalDescent = 0, maxSpeed = 0;
  let minAltitude = samples[0]?.elevation ?? 0, maxAltitude = minAltitude;
  let skiDistance = 0, skiVertical = 0, skiSeconds = 0;
  let maxSlope = 0, slopeSum = 0, slopeDistance = 0;
  let movingDistance = 0;
  const activityTimes = { movingTime: 0, stationaryTime: 0, ascentTime: 0, descentTime: 0 };
  for (let start = 0; start < samples.length;) {
    let end = start;
    while (end + 1 < samples.length && samples[end + 1].seconds) end++;
    smooth(samples, start, end);
    let anchor = samples[start].elevation;
    for (let i = start; i <= end; i++) {
      const { point, elevation } = samples[i];
      const sample = samples[i];
      if (moving(sample)) {
        movingDistance += sample.metres;
        activityTimes.movingTime += sample.seconds;
        const delta = elevation - samples[i - 1].elevation;
        if (delta > 0) activityTimes.ascentTime += sample.seconds;
        if (delta < 0) activityTimes.descentTime += sample.seconds;
      } else activityTimes.stationaryTime += sample.seconds;
      minAltitude = Math.min(minAltitude, elevation);
      maxAltitude = Math.max(maxAltitude, elevation);
      maxSpeed = Math.max(maxSpeed, point.speed!);
      const change = elevation - anchor;
      if (Math.abs(change) >= 5 || i === end) {
        totalAscent += Math.max(change, 0);
        totalDescent += Math.max(-change, 0);
        anchor = elevation;
      }
    }
    start = end + 1;
  }

  function record(start: number, end: number) {
    const first = samples[start], last = samples[end];
    if (!first || end <= start) return;
    let active = 0, metres = 0, peak = 0, drop = 0;
    let grade = 0, baseline = 0, steepest = 0;
    let previousSpeed = 0, windowDistance = 0, windowSeconds = 0;
    let windowStart = first, previousStart = first;
    for (let i = start + 1; i <= end; i++) {
      const s = samples[i];
      if (!moving(s)) {
        windowStart = s;
        previousSpeed = windowDistance = windowSeconds = 0;
        continue;
      }
      const descent = samples[i - 1].elevation - s.elevation;
      drop += descent;
      active += s.seconds;
      metres += s.metres;

      // Prefer measured speed. For position-only exports require two consecutive
      // intervals of at least a second so one bad fix cannot set the day's peak.
      const measured = s.point.gpsSpeed;
      if (measured !== undefined && measured >= 0 && measured < 150) {
        windowStart = s;
        peak = Math.max(peak, measured);
        previousSpeed = windowDistance = windowSeconds = 0;
      } else {
        // Bound the vertical contribution at 45° to limit noisy altitude changes.
        windowDistance += Math.hypot(s.metres, Math.min(Math.abs(descent), s.metres));
        windowSeconds += s.seconds;
        if (windowSeconds >= 1) {
          const speed = windowDistance * 3.6 / windowSeconds;
          const confirmed = Math.min(previousSpeed, speed);
          if (confirmed > peak && confirmed < 150) {
            // A single displaced fix inflates both legs, but not their endpoint span.
            const from = previousStart.point;
            const span = distance(from.lat, from.lon, s.point.lat, s.point.lon);
            const elapsed = (+s.point.time - +from.time) / 1000;
            const direct = Math.hypot(span, Math.min(span, Math.abs(previousStart.elevation - s.elevation)));
            peak = Math.max(peak, Math.min(confirmed, direct * 3.6 / elapsed));
          }
          previousStart = windowStart;
          windowStart = s;
          previousSpeed = speed;
          windowDistance = windowSeconds = 0;
        }
      }
      const slope = s.point.slope ?? 0;
      if (slope > 0) {
        grade += slope * s.metres;
        baseline += s.metres;
        steepest = Math.max(steepest, slope);
      }
    }
    if (end === start + 1) peak = last.point.speed ?? 0;
    // Short pistes still need sustained movement and meaningful horizontal travel.
    if (drop < 10 || active < 20 || metres < 100 || peak < 5) return;
    skiSeconds += active;
    skiDistance += metres;
    skiVertical += drop;
    slopeSum += grade;
    slopeDistance += baseline;
    maxSlope = Math.max(maxSlope, steepest);
    runs.push({
      id: runs.length + 1, startIndex: first.index, endIndex: last.index,
      startTime: first.point.time, endTime: last.point.time,
      duration: (+last.point.time - +first.point.time) / 1000,
      startElevation: first.elevation, endElevation: last.elevation,
      distance: metres, verticalDrop: drop, avgSpeed: metres * 3.6 / active,
      maxSpeed: peak, avgSlope: baseline ? grade / baseline : 0,
      ...heartRate(samples.slice(start, end + 1)),
    });
  }

  // Hysteresis: only a sustained climb out of the low point ends a descent.
  let top = 0, bottom = 0;
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    const low = samples[bottom];
    const climbed = s.elevation - low.elevation >= 15 &&
      +s.point.time - +low.point.time >= 15_000 &&
      s.point.cumulativeDistance! - low.point.cumulativeDistance! >= 50;
    if (s.boundary || climbed || s.elevation >= samples[top].elevation) {
      record(top, bottom);
      top = bottom = i;
    } else if (s.elevation < low.elevation) bottom = i;
  }
  record(top, bottom);
  // Preserve a useful speed for tracks with no classified descents.
  if (runs.length) maxSpeed = runs.reduce((max, run) => Math.max(max, run.maxSpeed), 0);
  const startTime = samples[0]?.point.time ?? new Date();
  const endTime = samples[samples.length - 1]?.point.time ?? startTime;
  const duration = Math.max(0, (+endTime - +startTime) / 1000);
  const totalDistance = points[points.length - 1]?.cumulativeDistance ?? 0;
  return { runs, stats: {
    totalDistance, totalAscent, totalDescent, skiDistance, skiVertical,
    minAltitude, maxAltitude, elevationDelta: maxAltitude - minAltitude,
    startTime, endTime, duration, maxSpeed, runCount: runs.length,
    avgSpeed: duration ? totalDistance * 3.6 / duration : 0,
    activityTimes,
    movingSpeed: activityTimes.movingTime ? movingDistance * 3.6 / activityTimes.movingTime : 0,
    avgSkiSpeed: skiSeconds ? skiDistance * 3.6 / skiSeconds : 0,
    maxSlope, avgSlope: slopeDistance ? slopeSum / slopeDistance : 0,
    ...heartRate(samples),
  } };
}
