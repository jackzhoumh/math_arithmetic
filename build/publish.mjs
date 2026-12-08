import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const releaseFiles = ['dist/index.html', 'dist/math_arithmetic.html', 'index.html'];
const obsoleteFiles = [
  'dist/math.html', 'math.html', 'out/web/app.js', 'out/web/app.css',
  'out/web/calculator/index.html', 'out/web/THIRD-PARTY-NOTICES.txt'
];

// Keep each copy as a regular file and stage the changes before updating public paths.
export async function publish(bytes) {
  await Promise.all(['dist', 'out'].map(dir => mkdir(dir, { recursive: true })));
  const stage = await mkdtemp('out/publish-');
  const staged = releaseFiles.map((_, i) => path.join(stage, 'next-' + i));
  const previous = [], installed = [], retired = [];
  try {
    await writeFile(staged[0], bytes);
    for (const copy of staged.slice(1)) await copyFile(staged[0], copy);
    for (const [i, target] of releaseFiles.entries()) {
      const backup = path.join(stage, 'previous-' + i);
      try { await copyFile(target, backup); previous[i] = backup; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    for (const [i, target] of releaseFiles.entries()) {
      await rename(staged[i], target);
      installed.push(i);
    }
    for (const target of releaseFiles) {
      if (!(await readFile(target)).equals(bytes)) throw new Error('Release differs at ' + target);
    }
    for (const [i, target] of obsoleteFiles.entries()) {
      const backup = path.join(stage, 'obsolete-' + i);
      try {
        const item = await lstat(target);
        if (item.isDirectory()) throw new Error('Expected a file at ' + target);
        await rename(target, backup);
        retired.push([target, backup]);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  } catch (error) {
    for (const [target, backup] of retired.reverse()) await rename(backup, target);
    for (const i of installed.reverse()) {
      if (previous[i]) await rename(previous[i], releaseFiles[i]);
      else await rm(releaseFiles[i]);
    }
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
