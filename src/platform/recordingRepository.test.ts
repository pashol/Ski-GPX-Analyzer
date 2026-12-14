import { beforeEach, expect, it, vi } from 'vitest';
import { filesystemMock as fs, Directory } from '../test/mocks/filesystem';
import { createRecordingRepository as create } from './recordingRepository';
import * as writer from '../utils/gpxWriter';

vi.mock('@capacitor/filesystem', async () => {
  const mock = await import('../test/mocks/filesystem');
  return { ...mock, Filesystem: mock.filesystemMock };
});
const point = { lat: 45, lon: 7, ele: 1000, time: new Date(1000), accuracy: 5, gpsSpeed: 0 };
const snapshot = { sessionId: 'test', phase: 'recording' as const, startTime: point.time, locationName: null, points: [point] };
const write = (path: string, data: string) => fs.writeFile({ directory: Directory.Data, path: `SkiGPXAnalyzer/${path}`, data });
beforeEach(() => { fs.reset(); vi.restoreAllMocks(); });

it('never falls back to stale points on a transient read error', async () => {
  const repo = create();
  await repo.saveCheckpoint(snapshot);
  await repo.saveCheckpoint({ ...snapshot, points: [point, point] });
  const read = fs.readFile.bind(fs);
  const spy = vi.spyOn(fs, 'readFile').mockImplementation(o => {
    if (o.path.endsWith('-2.json')) throw Error('IO');
    return read(o);
  });
  expect(await repo.loadRecovery()).toEqual({ status: 'unreadable', reason: 'read-error' });
  await expect(repo.quarantineInvalid()).rejects.toThrow();
  spy.mockRestore();
  expect(await repo.loadRecovery()).toMatchObject({ checkpoint: { sequence: 2 } });
});

it('isolates malformed recovery only on explicit request', async () => {
  const repo = create();
  await write('recording-autosave.json', '{');
  expect(await repo.loadRecovery()).toEqual({ status: 'unreadable', reason: 'invalid-data' });
  await repo.quarantineInvalid();
  expect(await repo.loadRecovery()).toEqual({ status: 'none' });
  expect([...fs.getStoredFiles().values()].map(v => v.data)).toEqual(['{']);
});

it('serializes frozen generations, survives failure, restart and corrupt newest', async () => {
  const repo = create();
  const points = [point];
  const first = repo.saveCheckpoint({ ...snapshot, points });
  points.push(point);
  await Promise.all([first, repo.saveCheckpoint({ ...snapshot, points })]);
  expect((await first).points).toHaveLength(1);
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('IO'));
  await expect(repo.saveCheckpoint(snapshot)).rejects.toThrow('IO');
  expect(await create().loadRecovery()).toMatchObject({ checkpoint: { sequence: 2, points } });
  await create().saveCheckpoint(snapshot);
  await write('checkpoints/test-3.json', '{');
  expect(await create().loadRecovery()).toMatchObject({ checkpoint: { sequence: 2 } });
  expect([...fs.getStoredFiles().keys()].filter(k => k.endsWith('.json'))).toHaveLength(2);
});

it('isolates sessions and reopens private raw data independently of GPX', async () => {
  const repo = create();
  await repo.saveCheckpoint({ ...snapshot, sessionId: 'other' });
  await repo.saveCheckpoint(snapshot);
  vi.spyOn(writer, 'generateGPX').mockImplementationOnce(() => { throw Error('GPX'); });
  const saved = await repo.finalize(snapshot);
  expect(saved.gpxPath).toBeNull();
  expect(await create().readSaved(saved)).toEqual(snapshot);
  expect((await create().finalize(snapshot)).sessionId).toBe('test');
  await expect(repo.finalize({ ...snapshot, points: [point, point] })).rejects.toThrow();
  await write('sessions/bad.json', '{}');
  expect(await create().loadLatestSaved()).toMatchObject({ snapshot });
  expect(await repo.loadRecovery()).toMatchObject({ checkpoint: { sessionId: 'other' } });
});

it('rejects invalid fixes and restores legacy dates even after graceful pause', async () => {
  const repo = create();
  for (const invalid of [{ lat: 91 }, { time: new Date(NaN) }]) {
    await expect(repo.saveCheckpoint({ ...snapshot, points: [{ ...point, ...invalid }] })).rejects.toThrow();
  }
  await write('recording-autosave.json', JSON.stringify({ points: [point], isGracefulPause: true }));
  expect(await repo.loadRecovery()).toMatchObject({ checkpoint: { points: [point] } });
  vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Error('IO'));
  expect(await repo.loadRecovery()).toMatchObject({ status: 'unreadable' });
});
