import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceBuildPaths } from '../desktop/backendProcess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { work } = workspaceBuildPaths(root);
const evidence = path.join(work, 'evidence', 'office-electron');
const suppliedInput = process.argv.slice(2).find(argument => !argument.startsWith('--'));
const input = suppliedInput ? await realpath(suppliedInput) : path.join(work, 'fixtures', 'ribbon');
const runtime = path.join(work, 'third-party', 'onlyoffice-9.1.0-runtime');
await stat(path.join(runtime, 'manifest.json'));
await mkdir(evidence, { recursive: true });
const output = await mkdtemp(path.join(evidence, 'run-'));
const require = createRequire(import.meta.url);
process.env.ELECTRON_CACHE = path.join(work, 'electron-cache');
const electron = require('electron');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HIVE_|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$)/i.test(key)));
Object.assign(env, {
  HIVE_BUILD_WORK_DIR: work,
  HIVE_OFFICE_RUNTIME: runtime,
  HIVE_OFFICE_SESSIONS: path.join(output, 'sessions'),
  HIVE_DESKTOP_USER_DATA: path.join(output, 'profile'),
  HIVE_DESKTOP_OFFSCREEN: '1',
  HIVE_OFFICE_VERIFY_RESULT: output,
  HIVE_OFFICE_VERIFY_INPUT: input,
  HIVE_OFFICE_VERIFY_PREVIEW: process.argv.includes('--preview') ? '1' : '0',
});
console.log(output);
const child = spawn(electron, ['--disable-gpu', path.join(root, 'scripts', 'office-electron-probe.mjs')], {
  cwd: root, windowsHide: true, env, stdio: 'inherit',
});
const deadline = setTimeout(() => child.kill(), 120000);
child.once('error', error => { console.error(error); process.exitCode = 1; });
child.once('exit', async (code, signal) => {
  clearTimeout(deadline);
  try {
    const report = JSON.parse(await readFile(path.join(output, 'result.json'), 'utf8'));
    if (code || signal || report.error) throw new Error(report.error || String(signal || code));
    try {
      process.kill(report.backend.pid, 0);
      throw new Error('The production C# backend is still running after HIVE exits.');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    report.checks.push('The production C# backend process exited with HIVE.');
    await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
});
