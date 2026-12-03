import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))

export function createSmokeProject({ buildApi = false } = {}) {
  const name = 'videoai-smoke-' + randomUUID()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), name + '-'))
  const override = path.join(root, 'backend/tests/support/compose.smoke.yml')
  const password = randomBytes(24).toString('hex')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|home|userprofile|systemroot|windir|appdata|localappdata|programdata|programfiles|temp|tmp|docker_.*|http_proxy|https_proxy|no_proxy)$/i.test(key)
  ))
  Object.assign(env, {
    COMPOSE_DISABLE_ENV_FILE: 'true',
    COMPOSE_PROJECT_NAME: name,
    SMOKE_BUILD_CONTEXT: tmp.replaceAll('\\', '/'),
    DB_NAME: 'video_ai_test',
    DB_USER: 'video_ai_user',
    DB_PASSWORD: password,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
    MASTER_KEY: randomBytes(32).toString('hex'),
    CORS_ORIGINS: 'https://app.example.com',
  })
  if (buildApi) {
    const backend = path.join(tmp, 'backend')
    fs.mkdirSync(backend)
    for (const file of ['package.json', 'package-lock.json', 'server.js', 'src']) {
      fs.cpSync(path.join(root, 'backend', file), path.join(backend, file), { recursive: true })
    }
    fs.mkdirSync(path.join(tmp, 'docker'))
    fs.copyFileSync(path.join(root, 'docker/api.Dockerfile'), path.join(tmp, 'docker/api.Dockerfile'))
  }
  const compose = (...args) => spawnSync('docker', [
    'compose', '-p', name, '-f', path.join(root, 'docker-compose.yml'), '-f', override, ...args,
  ], { cwd: root, env, encoding: 'utf8' })
  function port(service, containerPort) {
    const result = compose('port', service, String(containerPort))
    const match = /^127\.0\.0\.1:(\d+)$/.exec(result.stdout?.trim())
    if (result.status !== 0 || !match) throw new Error('No loopback port for test ' + service)
    return Number(match[1])
  }
  function close() {
    try {
      const result = compose('down', '--volumes', '--rmi', 'local')
      if (result.status !== 0) throw new Error('Failed to remove isolated project ' + name)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  return { compose, port, close, password }
}
