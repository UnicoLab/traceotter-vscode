const path = require('node:path');
const local = path.resolve(
    __dirname,
    '../.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
module.exports =
    process.env.AGENT_GRAPH_TEST_PYTHON ||
    (require('node:fs').existsSync(local) ? local : process.platform === 'win32' ? 'python' : 'python3');
