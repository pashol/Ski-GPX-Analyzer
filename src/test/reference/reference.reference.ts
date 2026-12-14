import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { it } from 'vitest';

import { analyze, checkCorpus, delta, listFiles, validateAnnotations, validateSplit } from './benchmark';
import { timestamp, type MetricSummary } from './referenceHelpers';

interface Snapshot {
  activities: Array<{ sha256: string; baselineAnalysis: MetricSummary | null }>;
}

function outputDirectory(dir: string) {
  const output = join(dir, '.analysis');
  if (lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Unsafe report directory');
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
  if (!git.status || dir.startsWith(realpathSync('.') + '/')) {
    for (const name of ['baseline', 'latest', 'delta', 'annotations', 'split']) {
      const result = spawnSync('git', ['check-ignore', '-q', `.analysis/${name}.json`], { cwd: dir });
      if (result.status !== 0) throw Error('Reference reports must be gitignored');
    }
  } else if (!process.env.REFERENCE_DIR || git.error) throw Error('Expected explicit external directory');
  mkdirSync(output, { recursive: true, mode: 0o700 });
  if (realpathSync(output) !== output) throw Error('Unsafe report directory');
  return output;
}

it('benchmarks private GPX files against a frozen snapshot', () => {
  const path = resolve(process.env.REFERENCE_DIR || 'testfiles');
  const files = listFiles(path);
  const dir = realpathSync(path);
  const output = outputDirectory(dir);
  const read = (name: string): unknown => {
    const file = join(output, `${name}.json`);
    if (!existsSync(file)) return undefined;
    if (!lstatSync(file).isFile()) throw Error('Expected a regular reference file');
    return JSON.parse(readFileSync(file, 'utf8'));
  };
  const write = (name: string, value: unknown) => {
    const target = join(output, `${name}.json`);
    const file = name === 'baseline' ? target : join(output, randomUUID());
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (file !== target) renameSync(file, target);
  };
  const mode = process.env.REFERENCE_MODE ?? 'compare';
  const baseline = read('baseline') as Snapshot | undefined;
  const sources = files.map(fileName => {
    const bytes = readFileSync(join(dir, fileName));
    return { bytes, fileName, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  checkCorpus(mode, sources, baseline?.activities);
  const results = sources.map(({ bytes, ...source }) => ({ ...source, ...analyze(bytes.toString('utf8')) }));
  const annotations = read('annotations');
  const labels = annotations === undefined ? [] : validateAnnotations(annotations, results).activities;
  const splitInput = read('split');
  const split = splitInput === undefined ? undefined : validateSplit(splitInput, results);
  const activities = results.map(result => {
    const spans = labels.find(a => a.sha256 === result.sha256)?.labels ?? [];
    const seconds = (confidence: 'checked' | 'approximate') => spans
      .filter(span => span.confidence === confidence)
      .reduce((sum, span) => sum + (timestamp(span.endTime) - timestamp(span.startTime)) / 1000, 0);
    return {
      ...result,
      split: split?.heldOut.includes(result.sha256) ? 'heldOut'
        : split?.tuning.includes(result.sha256) ? 'tuning' : 'unassigned',
      coverage: {
        status: spans.length ? 'labelled' : 'unlabelled', labelCount: spans.length,
        checkedSeconds: seconds('checked'), approximateSeconds: seconds('approximate'),
      },
    };
  });
  const report = {
    schemaVersion: 1, generatedAt: new Date().toISOString(),
    engineRevision: process.env.ENGINE_REVISION, engineSourceSha256: process.env.ENGINE_SHA256,
    activities,
  };
  if (baseline) {
    write('latest', report);
    write('delta', activities.map(({ sha256, baselineAnalysis }) => ({
      sha256, delta: delta(baselineAnalysis, baseline.activities.find(a => a.sha256 === sha256)!.baselineAnalysis),
    })));
  } else {
    write('baseline', report);
  }
  console.info(`${mode}: ${activities.length} activities in .analysis/`);
  if (activities.some(a => a.errors.length)) throw Error('Analysis errors recorded in private report');
});
