import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Run test files sequentially: the heavy ConfigPresenter-graph tests take
    // 4-6s under parallel worker contention and would otherwise trip the 5s
    // default per-test timeout nondeterministically (landmines prescribes
    // fileParallelism: false over maxWorkers for exactly this).
    fileParallelism: false,
    include: ['test/main/**/*.test.ts', 'test/main/**/*.spec.ts'],
    setupFiles: ['./test/setup.ts'],
    alias: {
      '#/': resolve('src/main/') + '/',
      '@argos/shared-contracts': resolve('../../packages/shared-contracts/src'),
      '@argos/shared': resolve('../../packages/shared/src'),
      '@argos/backend-core/': resolve('../../packages/backend-core/src/'),
      '@argos/shared-contracts/': resolve('../../packages/shared-contracts/src/'),
      '@argos/client-sdk/': resolve('../../packages/client-sdk/src/'),
      '@argos/agent-runtime': resolve('../../packages/agent-runtime/src'),
      '@argos/remote-control-runtime': resolve('../../packages/remote-control-runtime/src'),
      '@argos/remote-control-runtime/': resolve('../../packages/remote-control-runtime/src/'),
    },
    deps: {
      optimizer: {
        ssr: {
          include: ['@anthropic-ai/sdk']
        }
      }
    }
  },
  resolve: {
    alias: {
      '@argos/shared-contracts': resolve('../../packages/shared-contracts/src'),
      '@argos/shared': resolve('../../packages/shared/src'),
      '@argos/remote-control-runtime': resolve('../../packages/remote-control-runtime/src'),
    }
  }
})
