import { describe, expect, it } from 'vitest';
import { decimateByTime, inspectRawGPX, readTimedGPXSegments, summarizeAnalysis } from './referenceHelpers';
import { parseGPX } from '../../utils/gpxParser';
import { checkCorpus, listFiles, validateAnnotations, validateSplit } from './benchmark';

const iso = (s: number) => new Date(s * 1000).toISOString();
const pt = (s: number) => `<trkpt lat="1" lon="2"><ele>3</ele><time>${iso(s)}</time></trkpt>`;
const xml = `<gpx xmlns:v="urn:test"><metadata><time>${iso(500)}</time></metadata><trk>
  <trkseg>${pt(0)}${pt(1)}${pt(8)}${pt(9)}</trkseg><trkseg>${pt(300)}</trkseg></trk></gpx>`;

describe('private benchmark', () => {
  const activities = ['a', 'b'].map(sha256 => ({ sha256, raw: inspectRawGPX(xml) }));
  const label = {
    type: 'skiing', confidence: 'approximate', boundaryToleranceSeconds: 2,
    startTime: iso(2), endTime: iso(20), note: '',
  };
  it('guards empty inputs, frozen snapshots and changed sources', () => {
    expect(() => listFiles('src/test/reference/missing')).toThrow(/directory/);
    expect(() => listFiles('src/test/reference')).toThrow(/GPX/);
    expect(() => checkCorpus('baseline', activities, activities)).toThrow(/exists/);
    expect(() => checkCorpus('compare', activities, [{ sha256: 'c' }, activities[1]])).toThrow(/changed/);
    expect(() => checkCorpus('compare', activities, [...activities].reverse())).not.toThrow();
  });
  it('accepts partial labels only within recorded time and without overlap', () => {
    const validate = (labels: unknown[], sha256 = 'a') =>
      validateAnnotations({ schemaVersion: 1, activities: [{ sha256, labels }] }, activities);
    expect(validate([label]).activities[0].labels).toEqual([label]);
    expect(() => validate([label], 'other')).toThrow();
    expect(() => validate([label, label])).toThrow();
    for (const change of [{ startTime: 'bad' }, { startTime: iso(30) },
      { endTime: iso(400) }, { boundaryToleranceSeconds: -1 }, { confidence: 'guess' }]) {
      expect(() => validate([{ ...label, ...change }])).toThrow();
    }
  });
  it('requires known disjoint nonempty split sets', () => {
    const split = { schemaVersion: 1, tuning: ['a'], heldOut: ['b'] };
    expect(validateSplit(split, activities)).toEqual(split);
    for (const heldOut of [[], ['a'], ['c'], ['b', 'b']]) {
      expect(() => validateSplit({ ...split, heldOut }, activities)).toThrow();
    }
  });
});

describe('reference inventory', () => {
  it('isolates segment timing and preserves endpoints without derived fields or aliases', () => {
    expect(inspectRawGPX(xml)).toMatchObject({
      pointCount: 5, gapsOver30Seconds: 0, firstValidPointTime: iso(0), lastValidPointTime: iso(300),
      intervalSeconds: { median: 1, maximum: 7 },
    });
    const segments = readTimedGPXSegments(xml);
    Object.assign(segments[0][0], { speed: 2, gpsSpeed: 3 });
    const result = decimateByTime(segments, 5);
    expect(result.map(seg => seg.map(p => +p.time))).toEqual([[0, 8000, 9000], [300000]]);
    expect(result[0][0].speed).toBeUndefined();
    expect(result[0][0].gpsSpeed).toBe(3);
    result[0][0].time.setTime(4);
    expect(+segments[0][0].time).toBe(0);
    expect(() => decimateByTime(segments, 0)).toThrow();
    expect(() => decimateByTime([segments[0].reverse()], 1)).toThrow();
  });

  it('exposes source omissions and defects before parser defaults', () => {
    const bad = xml.replace(pt(8), `${pt(1)}${pt(0)}${pt(130)}
      <trkpt/><trkpt lat="91" lon="0"><ele>1x</ele><time>bad</time>
      <extensions><v:speed>0</v:speed><v:accuracy>2</v:accuracy></extensions></trkpt>`);
    expect(inspectRawGPX(bad)).toMatchObject({
      missingTimeCount: 1, invalidTimeCount: 1, invalidCoordinateCount: 1,
      missingCoordinateCount: 1, missingElevationCount: 1, invalidElevationCount: 1,
      duplicateTimeCount: 1, reversedTimeCount: 1, gapsOver120Seconds: 1,
      sourceSpeedCount: 1, sourceAccuracyCount: 1,
    });
    expect(() => readTimedGPXSegments(bad)).toThrow();
    expect(() => readTimedGPXSegments(xml.replace('</trk>', `${pt(400)}</trk>`))).toThrow();
    expect(() => inspectRawGPX('<gpx>')).toThrow();
  });

  it('rejects nonfinite metrics before JSON serialization', () => {
    const data = parseGPX(xml);
    data.stats.totalDistance = NaN;
    expect(() => summarizeAnalysis(data)).toThrow(/totalDistance/);
  });
});
