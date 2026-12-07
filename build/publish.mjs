import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Prepare every replacement before exposing updated public files. index.html is also
// regular file content on platforms where a checkout cannot use symbolic links.
export async function publish(bytes) {
  await mkdir('dist', { recursive: true });
  const stage = await mkdtemp('out/publish-');
  const targets = ['dist/math.html', 'math.html', 'index.html'];
  const staged = targets.map((_, i) => path.join(stage, 'next-' + i));
  const previous = [], installed = [];
  try {
    await writeFile(staged[0], bytes);
    await copyFile(staged[0], staged[1]);
    try { await link(staged[1], staged[2]); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EXDEV', 'EMLINK', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
      await copyFile(staged[1], staged[2]);
    }
    for (const [i, target] of targets.entries()) {
      const backup = path.join(stage, 'previous-' + i);
      try { await copyFile(target, backup); previous[i] = backup; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    for (const [i, target] of targets.entries()) {
      await rename(staged[i], target);
      installed.push(i);
    }
    for (const target of targets) {
      if (!(await readFile(target)).equals(bytes)) throw new Error('Release differs at ' + target);
    }
  } catch (error) {
    for (const i of installed.reverse()) {
      if (previous[i]) await rename(previous[i], targets[i]);
      else await rm(targets[i]);
    }
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
