import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'db',
    environment: 'node',
    // Интеграционные тесты поднимают Postgres в Docker (Testcontainers).
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
