'use strict';
const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs');
const { collect, interpreter, trusted } = require('./python');

const exclude = '**/{.*,*venv*,env,node_modules,site-packages,build,dist,site,__pycache__,vendor}/**';
const maxFiles = 5000;

async function architecture(ctx, entry, signal) {
    trusted();
    const folder = vscode.workspace.getWorkspaceFolder(entry);
    const root = folder?.uri.fsPath || path.dirname(entry.fsPath);
    const pattern = (glob) => new vscode.RelativePattern(folder || root, glob);
    const [priority, rest, python] = await Promise.all([
        vscode.workspace.findFiles(
            pattern(
                '**/{agent.py,graph.py,workflow.py,chain.py,pyproject.toml,langgraph.json,Dockerfile,Dockerfile.*,Containerfile,Makefile,settings.yaml,settings.yml,config.yaml,config.yml,config.toml,settings.toml,setup.py}',
            ),
            exclude,
            maxFiles,
        ),
        vscode.workspace.findFiles(
            pattern(
                '**/{*.py,pyproject.toml,langgraph.json,prompts.json,prompts.yaml,prompts.yml,README.md,requirements*.txt,pipelines/*.yaml,pipelines/*.yml}',
            ),
            exclude,
            maxFiles,
        ),
        interpreter(entry),
    ]);
    signal.throwIfAborted();
    const paths = [...new Set([entry, ...priority, ...rest].map((uri) => uri.fsPath))].slice(0, maxFiles);
    const known = new Set(paths);
    const buffers = {};
    for (const doc of vscode.workspace.textDocuments) {
        if (
            doc.isDirty &&
            doc.languageId === 'python' &&
            known.has(doc.uri.fsPath) &&
            doc.getText().length <= 600000
        )
            buffers[doc.uri.fsPath] = doc.getText();
    }
    const input = JSON.stringify({
        root,
        path: entry.fsPath,
        paths: paths.map((file) => path.relative(root, file)),
        buffers,
    });
    const result = await collect(python, ['-I', '-S', ctx.asAbsolutePath('python/project_index.py')], {
        cwd: root,
        input,
        signal,
        timeout: 25000,
    });
    return {
        root,
        paths,
        data: { ...result, name: path.basename(root), limited: paths.length === maxFiles },
    };
}

async function deployment(ctx, index, id, signal) {
    trusted();
    const selected = await destination(index, id);
    if (!selected) throw Error('Choose a file inside the indexed project.');
    const { paths, root } = index;
    const python = await interpreter(selected.uri);
    const input = JSON.stringify({
        root,
        path: selected.uri.fsPath,
        paths: paths.map((file) => path.relative(root, file)),
    });
    return collect(python, ['-I', '-S', ctx.asAbsolutePath('python/deployment.py')], {
        cwd: root,
        input,
        signal,
        timeout: 18000,
    });
}

// Webviews send only an index. Resolve and recheck the indexed file before opening it.
async function destination(index, id, target) {
    trusted();
    if (!index || !Number.isInteger(id) || !index.paths[id]) return;
    const file = index.paths[id];
    const [base, actual] = await Promise.all([fs.promises.realpath(index.root), fs.promises.realpath(file)]);
    const rel = path.relative(base, actual);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return;
    const declaration = index.data.files[id].targets.find(([name]) => name === target);
    return { uri: vscode.Uri.file(file), line: declaration?.[1] || 0, symbol: declaration?.[0] };
}
module.exports = { architecture, deployment, destination, exclude };
