import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceBuildPaths } from '../desktop/backendProcess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { work } = workspaceBuildPaths(root);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
Object.assign(env, {
  ELECTRON_CACHE: path.join(work, 'electron-cache'),
  HIVE_BUILD_WORK_DIR: work,
  HIVE_OFFICE_RUNTIME: path.join(work, 'third-party', 'onlyoffice-9.1.0-runtime'),
  HIVE_OFFICE_SESSIONS: path.join(work, 'office-sessions'),
  HIVE_DESKTOP_USER_DATA: path.join(work, 'profile-office-experiment'),
  HIVE_UPDATE_PACKAGED: '0',
});

async function run(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, cwd: root, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`命令退出：${code ?? signal}`)));
  });
}

await mkdir(env.HIVE_DESKTOP_USER_DATA, { recursive: true });
await run(process.execPath, ['scripts/prepare-office-runtime.mjs']);
await run(process.execPath, ['scripts/build-runtime.mjs']);
process.env.ELECTRON_CACHE = env.ELECTRON_CACHE;
const require = createRequire(import.meta.url);
await run(require('electron'), [root]);
