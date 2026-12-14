import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';

import type { TrackPoint } from '../utils/gpxParser';
import { generateGPX } from '../utils/gpxWriter';
import { writeTempFile } from './fileSaver';

export interface RecordingSnapshot {
  sessionId: string;
  startTime: Date;
  locationName: string | null;
  points: TrackPoint[];
  phase: 'recording' | 'pending-finalization';
}
export interface RecordingCheckpoint extends RecordingSnapshot {
  version: 2;
  sequence: number;
  savedAtMs: number;
}
export type RecoveryLookup =
  | { status: 'available'; checkpoint: RecordingCheckpoint }
  | { status: 'none' }
  | { status: 'unreadable'; reason: 'invalid-data' | 'read-error' };
export interface SavedRecording {
  sessionId: string;
  path: string;
  uri: string;
  gpxPath: string | null;
  pointCount: number;
  savedAtMs: number;
}

const root = 'SkiGPXAnalyzer';
const legacy = 'recording-autosave.json';
const directory = Directory.Data;
const options = (relative: string) => ({ path: `${root}/${relative}`, directory });
const sessionFile = (id: string) => `sessions/${id}.json`;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
class InvalidRecording extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidRecording('Invalid recording');
}
function date(value: unknown) {
  check(typeof value === 'string' && Number.isFinite(Date.parse(value)));
  return new Date(value);
}
function record(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
}
function decode(value: unknown, old = false): RecordingSnapshot {
  record(value);
  check(Array.isArray(value.points) && value.points.length);
  const points = value.points.map((p: unknown) => {
    record(p);
    const { lat, lon, ele } = p;
    check(typeof lat === 'number' && Math.abs(lat) <= 90 && typeof lon === 'number' && Math.abs(lon) <= 180);
    check(typeof ele === 'number' && ele >= -12000 && ele <= 100000);
    for (const field of ['gpsSpeed', 'accuracy', 'heartRate']) {
      check(p[field] == null || Number.isFinite(p[field]));
    }
    return { ...p, lat, lon, ele, time: date(p.time) };
  });
  const sessionId = old ? `legacy-${points[0].time.getTime()}` : value.sessionId;
  const phase = old ? 'recording' : value.phase;
  check(validId(sessionId) && (phase === 'recording' || phase === 'pending-finalization'));
  const locationName = value.locationName ?? null;
  check(locationName === null || typeof locationName === 'string');
  const startTime = old && !value.startTime ? points[0].time : date(value.startTime);
  return { sessionId, startTime, locationName, phase, points };
}

async function list(folder = '') {
  const path = folder ? `${root}/${folder}` : root;
  try {
    await Filesystem.mkdir({ path, directory, recursive: true });
  } catch { /* readdir below distinguishes an existing directory from an IO failure */ }
  const { files } = await Filesystem.readdir({ path, directory });
  return files.filter(f => f.type === 'file').map(f => f.name);
}
async function read(file: string): Promise<Record<string, unknown>> {
  const { data } = await Filesystem.readFile({ ...options(file), encoding: Encoding.UTF8 });
  check(typeof data === 'string');
  let value: unknown;
  try { value = JSON.parse(data); } catch { throw new InvalidRecording('Malformed recording'); }
  record(value);
  return value;
}
async function checkpoint(file: string): Promise<RecordingCheckpoint> {
  const data = await read(file);
  const session = decode(data, file === legacy);
  if (file === legacy) {
    return { ...session, version: 2, sequence: 0, savedAtMs: Number(data.timestamp) || session.startTime.getTime() };
  }
  const { savedAtMs, sequence } = data;
  check(data.version === 2 && typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0);
  check(typeof savedAtMs === 'number' && Number.isFinite(savedAtMs));
  check(file === `checkpoints/${session.sessionId}-${sequence}.json`);
  return { ...session, version: 2, sequence, savedAtMs };
}
async function checkpointFiles() {
  const files = (await list('checkpoints')).filter(n => /^[\w-]+-\d+\.json$/.test(n))
    .map(n => `checkpoints/${n}`);
  if ((await list()).includes(legacy)) files.push(legacy);
  return files;
}
async function completed(id: string) {
  check(validId(id));
  const data = await read(sessionFile(id));
  const snapshot = decode(data);
  check(snapshot.sessionId === id && data.version === 2 && data.kind === 'completed');
  const savedAtMs = data.savedAtMs;
  check(typeof savedAtMs === 'number' && Number.isFinite(savedAtMs));
  return { snapshot, savedAtMs };
}
async function descriptor(session: Awaited<ReturnType<typeof completed>>): Promise<SavedRecording> {
  const { sessionId, points } = session.snapshot;
  const file = options(sessionFile(sessionId));
  const { uri } = await Filesystem.getUri(file);
  const gpx = `tracks/${sessionId}.gpx`;
  const exists = await Filesystem.stat(options(gpx)).then(() => true, () => false);
  return { sessionId, uri, path: file.path, savedAtMs: session.savedAtMs,
    pointCount: points.length, gpxPath: exists ? options(gpx).path : null };
}
async function clear(id: string) {
  check(validId(id));
  for (const name of await list('checkpoints')) {
    if (name.match(/^([\w-]+)-\d+\.json(?:\.tmp)?$/)?.[1] === id) {
      await Filesystem.deleteFile(options(`checkpoints/${name}`));
    }
  }
  if (id.startsWith('legacy-') && (await list()).includes(legacy) && (await checkpoint(legacy)).sessionId === id) {
    await Filesystem.deleteFile(options(legacy));
  }
}

export function createRecordingRepository() {
  let pending = Promise.resolve();
  function enqueue<T>(work: () => Promise<T>) {
    const result = pending.then(work);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    saveCheckpoint(input: RecordingSnapshot) {
      const frozen = JSON.stringify(input);
      return enqueue(async () => {
        const session = decode(JSON.parse(frozen));
        const id = session.sessionId;
        check(!(await list('sessions')).includes(`${id}.json`));
        const generations = (await list('checkpoints'))
          .map(name => name.match(/^([\w-]+)-(\d+)\.json$/))
          .filter(match => match?.[1] === id)
          .map(match => Number(match![2])).sort((a, b) => b - a);
        const sequence = (generations[0] ?? 0) + 1;
        const path = `checkpoints/${id}-${sequence}.json`;
        await writeTempFile(path, JSON.stringify({ ...session, version: 2, sequence, savedAtMs: Date.now() }));
        const published = await checkpoint(path);
        let retained = false;
        for (const n of generations) {
          const old = `checkpoints/${id}-${n}.json`;
          try {
            await checkpoint(old);
            if (retained) await Filesystem.deleteFile(options(old));
            retained = true;
          } catch { /* preserve unreadable generations */ }
        }
        return published;
      });
    },
    loadRecovery() {
      return enqueue(async (): Promise<RecoveryLookup> => {
        try {
          const sessions = new Set(await list('sessions'));
          const files = await checkpointFiles();
          const latest = new Map<string, RecordingCheckpoint>();
          let error: RecoveryLookup = { status: 'none' };
          for (const path of files) {
            try {
              const next = await checkpoint(path);
              const id = next.sessionId;
              if (sessions.has(`${id}.json`)) {
                try {
                  await completed(id);
                  continue;
                } catch (error) {
                  if (!(error instanceof InvalidRecording)) throw error;
                }
              }
              if ((latest.get(id)?.sequence ?? -1) < next.sequence) latest.set(id, next);
            } catch (e) {
              // A transient I/O error could hide a newer generation. Never resume stale data.
              if (!(e instanceof InvalidRecording)) throw e;
              error = { status: 'unreadable', reason: 'invalid-data' };
            }
          }
          const best = [...latest.values()].sort((a, b) => b.savedAtMs - a.savedAtMs)[0];
          return best ? { status: 'available', checkpoint: best } : error;
        } catch { return { status: 'unreadable', reason: 'read-error' }; }
      });
    },
    quarantineInvalid() {
      return enqueue(async () => {
        const malformed: string[] = [];
        for (const path of await checkpointFiles()) {
          try { await checkpoint(path); } catch (error) {
            if (!(error instanceof InvalidRecording)) throw error;
            malformed.push(path);
          }
        }
        for (const path of malformed) {
          const from = options(path).path;
          await Filesystem.rename({ from, to: `${from}.${crypto.randomUUID()}.invalid`, directory, toDirectory: directory });
        }
      });
    },
    clearRecovery: (id: string) => enqueue(() => clear(id)),
    finalize(input: RecordingSnapshot) {
      const frozen = JSON.stringify(input);
      return enqueue(async () => {
        const session = decode(JSON.parse(frozen));
        const id = session.sessionId;
        if (!(await list('sessions')).includes(`${id}.json`)) {
          await writeTempFile(sessionFile(id), JSON.stringify({ ...session, kind: 'completed', version: 2, savedAtMs: Date.now() }));
        }
        const result = await completed(id);
        check(JSON.stringify(result.snapshot) === JSON.stringify(session));
        const saved = await descriptor(result);
        if (!saved.gpxPath) {
          try {
            const path = `tracks/${id}.gpx`;
            await writeTempFile(path, generateGPX(session.points, session.locationName ?? id));
            saved.gpxPath = options(path).path;
          } catch { /* raw session is authoritative */ }
        }
        await clear(id).catch(() => undefined);
        return saved;
      });
    },
    async readSaved(saved: SavedRecording) {
      const { snapshot } = await completed(saved.sessionId);
      return snapshot;
    },
    async loadLatestSaved() {
      let best: Awaited<ReturnType<typeof completed>> | undefined;
      for (const name of await list('sessions')) {
        if (!name.endsWith('.json')) continue;
        try {
          const candidate = await completed(name.slice(0, -5));
          if (!best || candidate.savedAtMs > best.savedAtMs) best = candidate;
        } catch { /* malformed sessions cannot hide other completed sessions */ }
      }
      return best ? { saved: await descriptor(best), snapshot: best.snapshot } : null;
    },
  };
}

export type RecordingRepository = ReturnType<typeof createRecordingRepository>;
export const recordingRepository = createRecordingRepository();
