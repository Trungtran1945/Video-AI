import 'dotenv/config'
// Dev orchestrator: `npm run dev` → API trong 1 terminal.
// Prod (`npm start` = node server.js) không đi qua file này.
// `--api-only` được giữ làm alias tương thích (không còn sidecar TTS nào để tắt).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(__dirname, '..');

let apiChild = null;
let shuttingDown = false;

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[dev] ${signal} — stopping api...`);
  try { if (apiChild && apiChild.exitCode === null) apiChild.kill('SIGTERM'); } catch (_) {}
  process.exit(code);
}

apiChild = spawn(process.execPath, ['server.js'], { cwd: BACKEND_DIR, stdio: 'inherit', env: process.env });
apiChild.on('exit', (code) => shutdown('api-exit', code ?? 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
