import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSmokeProject } from './support/isolatedCompose.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const config = spawnSync('docker', ['compose', '-f', path.join(root, 'docker-compose.yml'), 'config', '--quiet'], { cwd: root })
if (config.error?.code === 'ENOENT') {
  console.log('BLOCKED: Docker CLI unavailable; Compose config and runtime unverified')
  process.exit(0)
}
if (config.status !== 0) throw new Error('Base Compose configuration is invalid')
if (spawnSync('docker', ['info'], { cwd: root }).status !== 0) {
  console.log('BLOCKED: Docker daemon unavailable; Compose config verified, runtime unverified')
  process.exit(0)
}

const project = createSmokeProject({ buildApi: true })
try {
  const up = project.compose('up', '-d', '--build', '--wait', '--wait-timeout', '90', 'redis', 'postgres', 'api')
  if (up.status !== 0) throw new Error('Isolated Compose startup failed: ' + (up.stderr || '').slice(-1000))
  const origin = 'http://127.0.0.1:' + project.port('api', 3001)
  const options = { headers: { 'x-forwarded-proto': 'https' }, redirect: 'error' }
  const healthResponse = await fetch(origin + '/health', options)
  const health = await healthResponse.json()
  if (!healthResponse.ok || health.database?.persistenceState !== 'HEALTHY' ||
      health.redis !== 'connected' || health.bullmq !== 'available') {
    throw new Error('Isolated API did not report healthy PostgreSQL, Redis and BullMQ')
  }
  const readyResponse = await fetch(origin + '/ready', options)
  const ready = await readyResponse.json()
  if (readyResponse.status !== 200 || !ready.ready || ready.database?.persistenceState !== 'HEALTHY') {
    throw new Error('Isolated API is not ready')
  }
  console.log('PASS: isolated Docker API reports healthy PostgreSQL, Redis, BullMQ and readiness')
} finally {
  project.close()
}
