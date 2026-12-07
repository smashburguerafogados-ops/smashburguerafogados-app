import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['*.emu.ts'],
    testTimeout: 20000,
    hookTimeout: 60000,
    fileParallelism: false,
  },
})
