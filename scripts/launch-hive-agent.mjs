import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceBuildPaths } from '../desktop/backendProcess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { work } = workspaceBuildPaths(root);
const agentApp = path.join(work, 'agent-candidate');
const agentProfile = path.join(work, 'profile-agent');
const runtime = path.join(root, '..', '.work', '021-office-ribbon-theme', 'third-party', 'onlyoffice-9.1.0-runtime');
await access(path.join(agentApp, 'backend', 'bin', 'Debug', 'net10.0', 'Hive.Agent.dll'));
await access(path.join(agentApp, 'dist', 'index.html'));
const contextEnv = {
  ...process.env,
  HIVE_CONTEXT_EXTERNAL_AGENT: '1',
  HIVE_CONTEXT_AGENT_PROFILE: agentProfile,
  HIVE_BUILD_WORK_DIR: work,
  HIVE_DESKTOP_USER_DATA: path.join(work, 'profile-context'),
  HIVE_OFFICE_SESSIONS: path.join(work, 'office-sessions'),
  HIVE_UPDATE_PACKAGED: '0',
};
delete contextEnv.ELECTRON_RUN_AS_NODE;
delete contextEnv.HIVE_OFFICE_RUNTIME;
try {
  await access(path.join(runtime, 'manifest.json'));
  contextEnv.HIVE_OFFICE_RUNTIME = runtime;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function run(executable, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error('进程退出：' + (signal ?? code))));
  });
}

await mkdir(agentProfile, { recursive: true });
await run(process.execPath, ['scripts/build-runtime.mjs'], contextEnv);
const electron = createRequire(import.meta.url)('electron');
const agent = spawn(electron, [agentApp], {
  cwd: agentApp,
  env: { ...contextEnv, HIVE_AGENT_PROFILE: agentProfile, HIVE_AGENT_WORKSPACE: path.join(agentProfile, 'workspace') },
  stdio: 'ignore',
  detached: true,
  windowsHide: true,
});
await new Promise((resolve, reject) => { agent.once('spawn', resolve); agent.once('error', reject); });
agent.unref();
await run(electron, [root], contextEnv);
