import { describe, expect, it } from 'vitest';
import { calculateStatsAndRuns, parseGPX, type TrackPoint } from './gpxParser';
import { generateGPX } from './gpxWriter';

const fix = (seconds: number, metres: number, ele: number): TrackPoint => ({
  lat: metres / 111195, lon: 0, ele, time: new Date(seconds * 1000),
});

describe('ski analysis', () => {
  it('rejects a position excursion that returns on the next fix', () => {
    const points = Array.from({ length: 61 }, (_, t) =>
      fix(t, t * 10 + (t === 20 ? 30 : 0), 500 - 2 * t));
    expect(calculateStatsAndRuns(points).stats.maxSpeed).toBeCloseTo(Math.hypot(10, 2) * 3.6, 1);
  });

  it('retains a sparse descent with only its endpoints', () => {
    const { runs } = calculateStatsAndRuns([fix(0, 0, 500), fix(60, 600, 400)]);
    expect(runs).toHaveLength(1);
    expect(runs[0].maxSpeed).toBeCloseTo(36);
  });

  it('counts short descents separated by a sustained rise but not a shallow roller', () => {
    const points = Array.from({ length: 81 }, (_, t) => {
      const height = t <= 25 ? 100 - t * 0.6 : t <= 45 ? 85 + (t - 25) : 105 - (t - 45);
      return fix(t, t * 6, height + (t === 60 ? 5 : 0));
    });
    const { runs } = calculateStatsAndRuns(points);
    expect(runs).toHaveLength(2);
    expect(runs[0].verticalDrop).toBeCloseTo(15);
    expect(runs[1].verticalDrop).toBeCloseTo(35);
  });

  it('uses a confirmed downhill peak, excluding a single fast fix and transit after skiing', () => {
    const points = Array.from({ length: 61 }, (_, t) =>
      fix(t, t * 10 + (t >= 20 ? 20 : 0), 500 - 2 * t));
    points.push({ ...fix(300, 800, 380), segmentStart: true }, fix(304, 920, 380));
    const { stats, runs } = calculateStatsAndRuns(points);
    expect(runs[0].maxSpeed).toBeCloseTo(Math.hypot(10, 2) * 3.6, 1);
    expect(stats.maxSpeed).toBe(runs[0].maxSpeed);
  });

  it('does not replace measured device speed with a GPS geometry estimate', () => {
    const points = Array.from({ length: 61 }, (_, t) => ({ ...fix(t, t * 10, 500 - t), gpsSpeed: 32 }));
    expect(calculateStatsAndRuns(points).stats.maxSpeed).toBe(32);
  });
  it('rejects an isolated teleport without losing the return to the original path', () => {
    const { stats } = calculateStatsAndRuns([fix(0, 0, 200), fix(1, 2000, 900), fix(2, 20, 198), fix(3, 30, 197)]);
    expect(stats.maxAltitude).toBe(200);
    expect(stats.totalDistance).toBeCloseTo(30, 0);
  });
  it('excludes stationary elevation drift from ski vertical', () => {
    const points = Array.from({ length: 81 }, (_, i) => fix(i, i * 5, 200 - i));
    points.push(fix(100, 400, 100));
    expect(calculateStatsAndRuns(points).stats.skiVertical).toBeCloseTo(80);
  });
  it('distinguishes moving speed across all activities from elapsed and ski averages', () => {
    const { stats } = calculateStatsAndRuns([fix(0, 0, 100), fix(10, 100, 120), fix(20, 100, 120)]);
    expect(stats.movingSpeed).toBeCloseTo(36);
    expect(stats.avgSpeed).toBeCloseTo(18);
    expect(stats.avgSkiSpeed).toBe(0);
  });
  it('does not connect separate GPX segments', () => {
    const { stats } = parseGPX(`<gpx><trk>
      <trkseg><trkpt lat="0" lon="0"><ele>200</ele><time>2025-01-01T00:00:00Z</time></trkpt></trkseg>
      <trkseg><trkpt lat="0.001" lon="0"><ele>100</ele><time>2025-01-01T00:00:10Z</time></trkpt></trkseg>
    </trk></gpx>`);
    expect(stats.totalDistance).toBe(0);
    expect(stats.totalDescent).toBe(0);
  });

  it('rejects implausible uphill jumps even with reported speed', () => {
    const { stats } = calculateStatsAndRuns([fix(0, 0, 100), fix(6, 194, 116),
      { ...fix(7, 400, 200), gpsSpeed: 36 }]);
    expect(stats.totalDistance).toBe(0);
    expect(stats.maxSpeed).toBe(0);
  });

  it('round-trips measured speed in m/s and accuracy without exporting derived speed', () => {
    const xml = generateGPX([{ ...fix(0, 0, 100), accuracy: 5, gpsSpeed: 36 },
      { ...fix(1, 10, 99), speed: 30 }], 'Test');
    expect(xml).toContain('>10</');
    const { points } = parseGPX(xml);
    expect(points[0]).toMatchObject({ gpsSpeed: 36, accuracy: 5 });
    expect(points[1].gpsSpeed).toBeUndefined();
  });

  it.each([1, 10])('splits on a sustained climb at %is cadence', step => {
    const points = Array.from({ length: 240 / step + 1 }, (_, i) => {
      const t = i * step;
      return fix(t, t * 6, t <= 80 ? 200 - t : t <= 160 ? 40 + t : 360 - t);
    });
    const { stats } = calculateStatsAndRuns(points);
    expect(stats.runCount).toBe(2);
    expect(stats.skiDistance).toBeCloseTo(960, 0);
  });

  it('weights irregular intervals by time and keeps a stationary pause within one descent', () => {
    const points = Array.from({ length: 81 }, (_, t) => fix(t, t * 10, 200 - t));
    for (let i = 0; i <= 8; i++) points.push(fix(380 + i * 10, 800 + i * 50, 120 - i * 10));
    const { stats, runs } = calculateStatsAndRuns(points);
    expect(runs).toHaveLength(1);
    expect(runs[0].avgSpeed).toBeCloseTo(27);
    expect(stats.avgSkiSpeed).toBeCloseTo(27);
    expect(stats.avgSpeed).toBeCloseTo(1200 * 3.6 / 460);
  });

  it('excludes both edges of a bad fix and does not bridge missing travel', () => {
    const points = [fix(0, 0, 200), fix(10, 100, 180),
      { ...fix(15, 300, 900), accuracy: 60, gpsSpeed: 120, heartRate: 199 },
      fix(20, 200, 160), fix(400, 1400, 50), fix(410, 1500, 30)];
    const { stats } = calculateStatsAndRuns(points);
    expect(stats.totalDistance).toBeCloseTo(200, 0);
    expect(stats.totalDescent).toBe(40);
    expect(stats.maxAltitude).toBe(200);
    expect(stats.maxHeartRate).toBeUndefined();
    expect(stats.maxSpeed).toBeCloseTo(36);
    expect(stats.runCount).toBe(0);
  });

  it('ignores isolated altitude spikes in slope and vertical totals', () => {
    const points = Array.from({ length: 101 }, (_, i) => fix(i, 5 * i, i === 50 ? 300 : 200 - i));
    const { stats } = calculateStatsAndRuns(points);
    expect(stats.maxSlope).toBeLessThan(15);
    expect(stats.totalDescent).toBeCloseTo(100, 0);
  });

  it('rejects a short burst of altitude noise during a steady descent', () => {
    const points = Array.from({ length: 101 }, (_, i) =>
      fix(i, i * 5, 200 - i + (i >= 50 && i < 53 ? 60 : 0)));
    const { stats } = calculateStatsAndRuns(points);
    expect(stats.runCount).toBe(1);
    expect(stats.maxSlope).toBeLessThan(15);
    expect(stats.totalDescent).toBeCloseTo(100, 0);
  });
});
