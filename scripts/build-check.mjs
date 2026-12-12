import { spawnSync } from 'node:child_process';

const INTERVAL_MS = 5 * 60 * 1000;
const npmCli = process.env.npm_execpath;

function run(label, args) {
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { stdio: 'inherit', shell: false })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { stdio: 'inherit', shell: true });
  const code = result.status === null ? 1 : result.status;
  console.log('[build-check] ' + label + ' exit=' + code);
  return code === 0;
}

function check() {
  const passed = run('test', ['test']) && run('audit', ['run', 'audit']);
  console.log('[build-check] ' + new Date().toISOString() + ' ' + (passed ? 'PASS' : 'FAIL'));
}

check();
setInterval(check, INTERVAL_MS);
