const baseConfig = require('./jest.config.cjs');

module.exports = {
  ...baseConfig,
  testMatch: ['**/state/AppContext.realtime.integration.test.tsx'],
};
