#!/usr/bin/env node
// Một cổng vào cho mọi chế độ Docker: validate → dừng stack cũ → bật stack mới.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Giữ tên project suy ra từ thư mục `Video_AI` trước khi sửa compose, để container
// và volume cũ vẫn được nhận diện. CLI -p thắng COMPOSE_PROJECT_NAME và top-level name.
const project = 'video_ai';
const base = 'docker-compose.yml';

const stacks = {
  dev: [base],
  trial: ['docker-compose.trial.yml'],
  prod: ['docker-compose.prod.yml'],
  local: ['docker-compose.prod.yml', 'docker-compose.local.yml'],
};

function compose(args) {
  const result = spawnSync('docker', ['compose', '-p', project, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) {
    console.error(`Không chạy được docker: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const fileArgs = (files) => files.flatMap((file) => ['-f', file]);

const [command, ...rest] = process.argv.slice(2);
const target = stacks[command];

if (target) {
  const files = fileArgs(target);
  compose([...files, 'config', '--quiet']); // sai env/build → thoát trước, không đụng stack đang chạy
  compose(['-f', base, 'down', '--remove-orphans']);
  compose([...files, 'up', '-d', '--build', '--remove-orphans']);
} else if (command === 'down') {
  compose(['-f', base, 'down', '--remove-orphans']);
} else if (command === 'ps') {
  compose(['-f', base, 'ps', ...rest]);
} else if (command === 'logs') {
  compose(['-f', base, 'logs', '-f', ...rest]);
} else {
  console.log(`Usage: node scripts/docker-stack.mjs <${Object.keys(stacks).join('|')}|down|ps|logs>`);
  process.exit(1);
}
