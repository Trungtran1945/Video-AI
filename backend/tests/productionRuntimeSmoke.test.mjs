import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createSmokeProject } from './support/isolatedCompose.mjs'

const backendRoot = fileURLToPath(new URL('../', import.meta.url))
const hasDocker = spawnSync('docker', ['info'], { encoding: 'utf8' }).status === 0
const project = hasDocker ? createSmokeProject() : null
const runnerDb = process.env.TEST_DATABASE_URL || (process.env.RUN_TESTS_RUNNER === '1' && process.env.DATABASE_URL)
if (!project && !runnerDb) {
  console.log('BLOCKED: Docker or a dedicated test database is required to probe production startup')
  process.exit(0)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'videoai-boot-'))
let child
try {
  let databaseUrl = runnerDb
  let redisPort = 1
  if (project) {
    const up = project.compose('up', '-d', '--wait', '--wait-timeout', '90', 'postgres', 'redis')
    if (up.status !== 0) throw new Error('Isolated PostgreSQL/Redis startup failed')
    databaseUrl = 'postgresql://video_ai_user:' + project.password + '@127.0.0.1:' + project.port('postgres', 5432) + '/video_ai_test'
    redisPort = project.port('redis', 6379)
  }
  const env = {
    ...process.env, NODE_ENV: 'production', PORT: '0', STORAGE_DIR: tmp, STORAGE_PROVIDER: 'local',
    DATABASE_URL: databaseUrl, REDIS_URL: '', REDIS_TLS: 'false', REDIS_PASSWORD: '', REDIS_HOST: '127.0.0.1',
    REDIS_PORT: String(redisPort), JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: randomBytes(32).toString('hex'), MASTER_KEY: randomBytes(32).toString('hex'),
    STRICT_SECRETS: 'true', CORS_ORIGINS: 'https://app.example.com', ADMIN_EMAIL: '', ADMIN_PASSWORD: '',
    SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '',
  }
  child = spawn(process.execPath, ['server.js'], { cwd: backendRoot, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const until = Date.now() + 45000
  let port = 0
  while (child.exitCode === null && !port && Date.now() < until) {
    await delay(200)
    port = Number(output.match(/Backend running at http:\/\/localhost:(\d+)/)?.[1] || 0)
  }
  if (!project) {
    assert.notEqual(child.exitCode, null, 'production without Redis must exit')
    assert.notEqual(child.exitCode, 0)
    assert.match(output, /Redis unavailable|FATAL/)
    console.log('PASS: production startup fails without Redis; full boot BLOCKED without Docker')
  } else {
    assert.ok(port > 0 && port <= 65535, 'production boot must report an ephemeral port')
    const origin = 'http://127.0.0.1:' + port
    const options = { headers: { 'x-forwarded-proto': 'https' }, redirect: 'error' }
    const healthResponse = await fetch(origin + '/health', options)
    const health = await healthResponse.json()
    assert.equal(healthResponse.status, 200)
    assert.equal(health.database?.persistenceState, 'HEALTHY')
    assert.equal(health.redis, 'connected')
    assert.equal(health.bullmq, 'available')
    const readyResponse = await fetch(origin + '/ready', options)
    const ready = await readyResponse.json()
    assert.equal(readyResponse.status, 200)
    assert.equal(ready.ready, true)
    assert.equal(ready.database?.persistenceState, 'HEALTHY')
    assert.equal(ready.redis, 'connected')
    for (const directory of ['uploads', 'outputs', 'tmp']) {
      assert.ok(fs.statSync(path.join(tmp, directory)).isDirectory(), 'production boot initializes ' + directory)
    }
    console.log('PASS: production startup, storage, health and readiness with isolated PostgreSQL and Redis')
  }
} finally {
  try {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await Promise.race([exited, delay(2000)])
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
    project?.close()
  }
}
