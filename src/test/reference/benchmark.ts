import { readdirSync, statSync } from 'node:fs';
import { calculateStatsAndRuns, parseGPX } from '../../utils/gpxParser';
import {
  decimateByTime, distribution, inspectRawGPX, readTimedGPXSegments, summarizeAnalysis,
  timestamp, type MetricSummary, type RawInventory,
} from './referenceHelpers';

interface Source { sha256: string }
interface Recording extends Source { raw: RawInventory }

export function listFiles(dir: string) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw Error('Missing reference directory');
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && /\.gpx$/i.test(file.name)).map(file => file.name).sort();
  if (!files.length) throw Error('No GPX files in reference directory');
  return files;
}

export function checkCorpus(mode: string, current: Source[], baseline?: Source[]) {
  if (mode === 'baseline') {
    if (baseline) throw Error('Baseline already exists');
    return;
  }
  if (mode !== 'compare') throw Error('Expected REFERENCE_MODE=baseline or compare');
  if (!baseline) throw Error('Create a baseline first with REFERENCE_MODE=baseline');
  const hashes = (sources: Source[]) => sources.map(s => s.sha256).sort().join(',');
  if (hashes(current) !== hashes(baseline)) throw Error('Corpus changed since baseline');
}

const types = ['skiing', 'lift', 'stationary', 'transit', 'unknown'] as const;
interface ReferenceLabel {
  type: typeof types[number];
  startTime: string;
  endTime: string;
  boundaryToleranceSeconds: number;
  confidence: 'checked' | 'approximate';
  note: string;
}
export interface ReferenceAnnotations {
  schemaVersion: 1;
  activities: Array<Source & { labels: ReferenceLabel[] }>;
}
export interface ReferenceSplit { schemaVersion: 1; tuning: string[]; heldOut: string[] }

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected object');
  return input as Record<string, unknown>;
}

export function validateAnnotations(input: unknown, activities: Recording[]): ReferenceAnnotations {
  const data = record(input);
  if (data.schemaVersion !== 1 || !Array.isArray(data.activities)) throw Error('Invalid annotations');
  const seen = new Set<string>();
  for (const entry of data.activities) {
    const { sha256, labels } = record(entry);
    const raw = activities.find(a => a.sha256 === sha256)?.raw;
    if (!raw || typeof sha256 !== 'string' || seen.has(sha256) || !Array.isArray(labels))
      throw Error('Invalid annotated activity');
    seen.add(sha256);
    const first = timestamp(raw.firstValidPointTime);
    const last = timestamp(raw.lastValidPointTime);
    if (!(first < last)) throw Error('Invalid recording bounds');
    const spans = labels.map(value => {
      const label = record(value);
      const start = timestamp(label.startTime);
      const end = timestamp(label.endTime);
      const tolerance = label.boundaryToleranceSeconds;
      if (!(first <= start && start < end && end <= last) ||
          !types.some(t => t === label.type) || typeof label.note !== 'string' ||
          (label.confidence !== 'checked' && label.confidence !== 'approximate') ||
          typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0)
        throw Error('Invalid reference label');
      return { start, end };
    }).sort((a, b) => a.start - b.start);
    if (spans.some((span, i) => i && span.start < spans[i - 1].end)) throw Error('Overlapping labels');
  }
  return input as ReferenceAnnotations;
}

export function validateSplit(input: unknown, activities: Source[]): ReferenceSplit {
  const { schemaVersion, tuning, heldOut } = record(input);
  if (schemaVersion !== 1 || !Array.isArray(tuning) || !Array.isArray(heldOut) ||
      !tuning.length || !heldOut.length) throw Error('Invalid reference split');
  const hashes = [...tuning, ...heldOut];
  if (new Set(hashes).size !== hashes.length || hashes.some(h => !activities.some(a => a.sha256 === h)))
    throw Error('Unknown or duplicate split hash');
  return { schemaVersion, tuning, heldOut };
}

export function delta(current: MetricSummary | null, previous: MetricSummary | null) {
  if (!current || !previous) return null;
  const { runs, ...totals } = current;
  return Object.fromEntries((Object.keys(totals) as Array<keyof typeof totals>)
    .map(key => [key, totals[key] - previous[key]]));
}

function inconsistencies(metrics: MetricSummary) {
  const warnings: string[] = [];
  if (metrics.skiDistanceM > metrics.totalDistanceM) warnings.push('Ski distance exceeds total');
  if (metrics.runs.length !== metrics.runCount || metrics.runs.some((run, i, runs) =>
    run.startIndex > run.endIndex || timestamp(run.startTime) > timestamp(run.endTime) ||
    (i && run.startIndex < runs[i - 1].endIndex))) warnings.push('Inconsistent runs');
  return warnings;
}

export function analyze(xml: string) {
  const raw = inspectRawGPX(xml);
  const warnings: string[] = [];
  const errors: string[] = [];
  if (raw.segmentCount > 1) warnings.push('Engine receives flattened segments');
  if (raw.gapsOver30Seconds) warnings.push('Source gaps over 30 seconds');
  if (!raw.sourceSpeedCount) warnings.push('No source speed');
  if (!raw.sourceAccuracyCount) warnings.push('No source accuracy');
  let baselineAnalysis: MetricSummary | null = null;
  const comparisons = [];
  try {
    const data = parseGPX(xml);
    baselineAnalysis = summarizeAnalysis(data);
    warnings.push(...inconsistencies(baselineAnalysis));
    let segments;
    try {
      segments = readTimedGPXSegments(xml, raw, data);
    } catch (error) {
      warnings.push(`Skipped thinning: ${(error as Error).message}`);
      return { raw, baselineAnalysis, warnings, comparisons: [], errors };
    }
    for (const requestedIntervalSeconds of [1, 5, 10]) {
      const retained = decimateByTime(segments, requestedIntervalSeconds);
      const intervalSeconds = distribution(retained.flatMap(segment =>
        segment.slice(1).map((p, i) => (+p.time - +segment[i].time) / 1000)));
      const points = retained.flat();
      const metrics = summarizeAnalysis(calculateStatsAndRuns(points));
      const notes = inconsistencies(metrics);
      if ((raw.intervalSeconds.median ?? 0) > requestedIntervalSeconds)
        notes.push('Source cadence is coarser; no interpolation');
      comparisons.push({
        requestedIntervalSeconds, retainedPoints: points.length, intervalSeconds,
        actualMedianIntervalSeconds: intervalSeconds.median, metrics, warnings: notes,
        deltaFromOriginal: delta(metrics, baselineAnalysis),
      });
    }
  } catch (error) {
    errors.push(error instanceof Error && error.message.startsWith('Invalid metric:')
      ? error.message : 'Engine analysis failed');
  }
  return { raw, baselineAnalysis, comparisons, warnings, errors };
}
