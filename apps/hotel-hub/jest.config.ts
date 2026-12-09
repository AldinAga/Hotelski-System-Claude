import type { Config } from 'jest';

// Same layout as hotel-api: unit specs in src, e2e specs in test, one worker
// (the specs share one database per worker).
const config: Config = {
  rootDir: '.',
  testRegex: '(src|test)/.*(\\.spec|\\.e2e-spec)\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  transform: { '^.+\\.ts$': 'ts-jest' },
  testEnvironment: 'node',
  maxWorkers: 1,
};

export default config;
