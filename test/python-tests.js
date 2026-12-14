'use strict';
const { spawnSync } = require('node:child_process');
const result = spawnSync(require('./python-path'), ['-m', 'unittest', 'discover', '-s', 'test', '-v'], {
    stdio: 'inherit',
    env: { ...process.env, LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
