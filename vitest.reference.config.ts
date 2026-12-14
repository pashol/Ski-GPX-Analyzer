import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Snapshot exactly the sources Vitest will load, even during concurrent edits.
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
const revision = git('rev-parse', 'HEAD');
const committed = process.env.REFERENCE_ENGINE === 'head';
const paths = committed ? git('ls-tree', '-r', '--name-only', revision, 'src/utils')
  : git('ls-files', '--cached', '--others', '--exclude-standard', 'src/utils');
const hash = createHash('sha256');
const sources = new Map<string, string>();
for (const path of paths.split('\n').sort()) {
  if (!/^src\/utils\/(gpxParser|fitParser|skiAnalysis|analysis\/.*)\.ts$/.test(path) ||
      path.endsWith('.test.ts')) continue;
  const source = committed ? execFileSync('git', ['show', `${revision}:${path}`], { encoding: 'utf8' })
    : readFileSync(path, 'utf8');
  hash.update(path).update('\0').update(source).update('\0');
  sources.set(resolve(path), source);
}

export default defineConfig({
  plugins: [{
    name: 'reference-engine',
    enforce: 'pre',
    load: id => sources.get(id),
  }],
  test: {
    env: { ENGINE_REVISION: revision, ENGINE_SHA256: hash.digest('hex') },
    include: ['src/test/reference/*.reference.ts'],
    environment: 'jsdom',
    testTimeout: 600_000,
    fileParallelism: false,
  },
});
