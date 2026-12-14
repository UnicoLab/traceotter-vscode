'use strict';
const path = require('node:path');

// Resolve only to files already found inside the workspace. Do not process env or dependencies.
function entries(text, configPath, files) {
    const { graphs } = JSON.parse(text);
    if (!graphs || typeof graphs !== 'object' || Array.isArray(graphs)) return [];
    const result = [];
    for (const [name, decl] of Object.entries(graphs)) {
        const match = typeof decl === 'string' && /^(.+):([_\p{ID_Start}][_\p{ID_Continue}]*)$/u.exec(decl);
        if (!match) continue;
        const [, module, symbol] = match;
        const relative = module.endsWith('.py') ? module : module.replaceAll('.', path.sep) + '.py';
        const file = path.resolve(path.dirname(configPath), relative);
        if (files.has(file)) result.push({ name, symbol, file });
    }
    return result;
}
module.exports = { entries };
