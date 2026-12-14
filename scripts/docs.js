// Use the same mascot in VS Code and on the site without committing a second copy.
'use strict';
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const operation = process.argv[2];
if (!['build', 'serve'].includes(operation)) throw Error('Expected build or serve');
fs.copyFileSync('media/icon.png', 'docs/assets/otter.png');
const args = ['--python', '3.12', '--from', 'zensical==0.1.6', 'zensical', operation];
if (operation === 'build') args.push('--clean', '--strict');
execFileSync('uvx', [...args, ...process.argv.slice(3)], { stdio: 'inherit' });
if (operation === 'build') {
    execFileSync('uv', ['run', '--python', '3.12', 'scripts/check_docs.py'], {
        stdio: 'inherit',
    });
}
