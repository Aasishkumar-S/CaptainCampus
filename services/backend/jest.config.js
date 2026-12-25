module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  // Admin SDK 14 uses jose's ESM distribution. Jest 29's CommonJS runner
  // needs a test-only transform for it; Node 22 loads it natively in the app.
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '^.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true, module: 'CommonJS' }, isolatedModules: true }],
  },
  // Also transform the XLSX archiver's private ESM dependencies in Jest.
  transformIgnorePatterns: ['(?<!archiver-node)[/\\\\]node_modules[/\\\\](?!(?:jose|archiver-node)[/\\\\])'],
  moduleNameMapper: {
    '^@captain-campus/shared_types$': '<rootDir>/../../packages/shared_types/src/index.ts'
  },
  setupFiles: ['<rootDir>/src/tests/setup.ts'],
  coverageDirectory: 'coverage',
  collectCoverageFrom: ['src/**/*.ts', '!src/tests/**']
};
