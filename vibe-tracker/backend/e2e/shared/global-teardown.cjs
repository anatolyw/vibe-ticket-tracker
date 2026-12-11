const { existsSync, readFileSync, rmSync } = require('fs');
const { resolve } = require('path');

async function teardown() {
  const projectRoot = resolve(__dirname, '../../..');
  const serverInfoPath = resolve(projectRoot, 'tmp/.vibe-tracker-e2e-server.json');
  try {
    if (existsSync(serverInfoPath)) {
      const { pid, baseDir, docRoot } = JSON.parse(readFileSync(serverInfoPath, 'utf-8'));
      if (pid) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* already stopped */ }
      }
      if (docRoot) {
        try { rmSync(docRoot, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      if (baseDir) {
        try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      rmSync(serverInfoPath, { force: true });
    }
  } catch { /* ignore */ }
}

module.exports = teardown;
