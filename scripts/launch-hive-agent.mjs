import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceBuildPaths } from '../desktop/backendProcess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { work } = workspaceBuildPaths(root);
const agentApp = path.resolve(process.env.HIVE_CONTEXT_AGENT_SOURCE || 'K:\\Hive-Core\\Hive-agent');
const agentProfile = path.resolve(process.env.HIVE_CONTEXT_AGENT_PROFILE || process.env.HIVE_AGENT_PROFILE ||
  path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'hive-agent'));
const agentDist = path.join(work, 'agent-actual-dist');
const agentArtifacts = path.join(work, 'agent-actual-artifacts');
const agentProject = path.join(agentApp, 'backend', 'Hive.Agent.csproj');
const agentBackend = path.join(agentArtifacts, 'bin', 'Hive.Agent', 'debug', 'Hive.Agent.dll');
await access(agentProject);
const agentTypeScript = path.join(agentApp, 'node_modules', 'typescript', 'bin', 'tsc');
const agentVite = path.join(agentApp, 'node_modules', 'vite', 'bin', 'vite.js');
try {
  await Promise.all([access(agentTypeScript), access(agentVite)]);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  throw new Error('Hive-agent 缺少前端依赖，请先在 ' + agentApp + ' 运行 npm ci。');
}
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

function run(executable, args, env, { cwd = root, windowsHide = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, stdio: 'inherit', windowsHide });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error('进程退出：' + (signal ?? code))));
  });
}

const buildAgentUi = async () => {
  await run(process.execPath, [agentTypeScript, '--noEmit'], contextEnv, { cwd: agentApp });
  await run(process.execPath, [agentVite, 'build', '--base', './', '--outDir', agentDist, '--emptyOutDir'], contextEnv, { cwd: agentApp });
};
console.log('正在构建 HIVE Context 和 Hive-agent，完成后打开 HIVE Context 主窗口。');
await Promise.all([
  buildAgentUi(),
  run('dotnet', ['build', agentProject, '--nologo', '-p:ArtifactsPath=' + agentArtifacts], contextEnv),
  run(process.execPath, ['scripts/build-runtime.mjs'], contextEnv),
]);
const electron = createRequire(import.meta.url)('electron');
const agent = spawn(electron, [agentApp], {
  cwd: agentApp,
  env: { ...contextEnv, HIVE_AGENT_PROFILE: agentProfile, HIVE_AGENT_BACKEND_DLL: agentBackend, HIVE_AGENT_DIST_DIR: agentDist },
  stdio: 'ignore',
  detached: true,
  windowsHide: true,
});
await new Promise((resolve, reject) => { agent.once('spawn', resolve); agent.once('error', reject); });
agent.unref();
// Windows uses the process startup show state when Electron first presents its main window.
await run(electron, [root], contextEnv, { windowsHide: false });
