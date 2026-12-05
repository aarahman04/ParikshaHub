import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const [scenario = 'all', seed = 'sample'] = process.argv.slice(2)
for (const runner of scenario === 'all' ? ['scenarios', 'workflows'] : ['1', '2'].includes(scenario) ? ['scenarios'] : ['workflows']) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${runner}.js`, import.meta.url)),
    scenario, seed], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
