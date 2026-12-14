'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');
const formats = { yaml: ['yaml', 'yml'], json: ['json'], jsonl: ['jsonl', 'ndjson'] };
const limit = 2 * 1024 * 1024;

// Direct writes are confined to generated dataset filenames in the selected workspace.
// Other locations always require a native picker.
const managed = /^[a-z0-9][a-z0-9_-]{0,63}\.traceotter\.(yaml|json|jsonl)$/;
const saving = new Set();
const revision = (bytes) => createHash('sha256').update(bytes).digest('hex');
function ensureSaved(workspace, uri) {
    if (workspace.textDocuments.some((d) => d.uri.toString() === uri.toString() && d.isDirty))
        throw Error('Save or revert the open editor before replacing this file.');
}
async function inspect(file) {
    try {
        return await fs.lstat(file);
    } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
    }
}
async function projectFile(vscode, folder, request) {
    const { action, name, format, text } = request;
    if (!folder.fsPath || folder.scheme !== 'file')
        throw Error('Use a file-backed project or choose Save file.');
    const root = path.join(folder.fsPath, 'datasets');
    const info = await inspect(root);
    if (info && !info.isDirectory())
        throw Error('The datasets path must be a regular folder inside this project.');
    if (action === 'list') {
        const rows = info
            ? (await fs.readdir(root, { withFileTypes: true }))
                  .filter((f) => f.isFile() && managed.test(f.name))
                  .map((f) => f.name)
                  .sort()
            : [];
        return { action: 'list', names: rows };
    }
    const match = typeof name === 'string' && managed.exec(name);
    if (!match) throw Error('Choose a valid dataset filename.');
    const file = path.join(root, name);
    const uri = vscode.Uri.file(file);
    const found = await inspect(file);
    if (found && (!found.isFile() || found.size > limit))
        throw Error('Choose a regular dataset file up to 2 MiB.');
    if (action === 'read' || action === 'editFile') {
        if (!found) throw Error('The dataset no longer exists. Refresh the project list.');
        if (action === 'editFile') {
            await vscode.window.showTextDocument(uri, { preview: false });
            return { action: 'revealed' };
        }
        ensureSaved(vscode.workspace, uri);
        const bytes = await fs.readFile(file);
        if (bytes.length > limit) throw Error('Use a dataset of at most 2 MiB.');
        return {
            action: 'opened',
            name,
            managed: true,
            format: match[1],
            revision: revision(bytes),
            text: bytes.toString('utf8'),
        };
    }
    if (
        action !== 'store' ||
        match[1] !== format ||
        typeof text !== 'string' ||
        !text.trim() ||
        Buffer.byteLength(text) > limit
    )
        throw Error('Choose a matching format and keep the dataset within 2 MiB.');
    ensureSaved(vscode.workspace, uri);
    const changed = 'The project file changed. Reopen it or choose a new filename to save a copy.';
    if (request.revision && !found) throw Error(changed);
    if (!info) await fs.mkdir(root, { recursive: true });
    if (!request.revision) {
        try {
            await fs.writeFile(file, text, { flag: 'wx', mode: 0o600 });
        } catch (e) {
            if (e.code === 'EEXIST')
                throw Error('A dataset with this filename already exists. Open it or choose another name.');
            throw e;
        }
    } else {
        const temp = path.join(root, '.traceotter-' + randomUUID() + '.tmp');
        await fs.writeFile(temp, text, { flag: 'wx', mode: 0o600 });
        try {
            // Check the disk version immediately before replacing it. An imported file
            // may have been edited in another window since this panel opened.
            const current = await inspect(file);
            if (
                !current?.isFile() ||
                current.size > limit ||
                revision(await fs.readFile(file)) !== request.revision
            )
                throw Error(changed);
            ensureSaved(vscode.workspace, uri);
            await fs.rename(temp, file);
        } finally {
            await fs.rm(temp, { force: true });
        }
    }
    return { action: 'stored', managed: true, name, format, revision: revision(text) };
}

async function datasetFile(vscode, folder, request) {
    const { window, workspace, Uri } = vscode;
    if (request.action === 'store') {
        const id = JSON.stringify([folder.fsPath, request.name]);
        if (saving.has(id))
            throw Error('Another panel is saving this dataset. Reopen the file after it finishes.');
        saving.add(id);
        try {
            return await projectFile(vscode, folder, request);
        } finally {
            saving.delete(id);
        }
    }
    if (['list', 'read', 'editFile'].includes(request.action)) return projectFile(vscode, folder, request);
    const save = request.action === 'save';
    if (save) {
        if (
            !Object.hasOwn(formats, request.format) ||
            typeof request.text !== 'string' ||
            !request.text ||
            Buffer.byteLength(request.text) > limit
        )
            throw Error('Select YAML, JSON or JSONL and keep the dataset within 2 MiB.');
        const uri = await window.showSaveDialog({
            defaultUri: Uri.joinPath(folder, 'agent.traceotter.' + request.format),
            filters: { 'TraceOtter dataset': formats[request.format] },
            saveLabel: 'Save dataset',
            title: 'Save reviewed inputs and expectations',
        });
        if (!uri) return null;
        if (!formats[request.format].includes(path.extname(uri.path).slice(1).toLowerCase()))
            throw Error('Use an extension matching the selected format.');
        ensureSaved(workspace, uri);
        await workspace.fs.writeFile(uri, Buffer.from(request.text, 'utf8'));
        return { action: 'saved', name: path.basename(uri.path) };
    }
    if (request.action !== 'open') throw Error('Unknown file action.');
    const [uri] =
        (await window.showOpenDialog({
            defaultUri: folder,
            canSelectMany: false,
            filters: { 'TraceOtter datasets': ['yaml', 'yml', 'json', 'jsonl', 'ndjson'] },
            openLabel: 'Review dataset',
        })) || [];
    if (!uri) return null;
    if (!/\.(ya?ml|jsonl?|ndjson)$/i.test(uri.path)) throw Error('Select a YAML, JSON or JSONL dataset.');
    const name = path.basename(uri.path);
    if (
        folder.fsPath &&
        uri.scheme === 'file' &&
        managed.test(name) &&
        path.dirname(uri.fsPath) === path.join(folder.fsPath, 'datasets')
    )
        return projectFile(vscode, folder, { action: 'read', name });
    ensureSaved(workspace, uri);
    if ((await workspace.fs.stat(uri)).size > limit) throw Error('Use a dataset of at most 2 MiB.');
    const bytes = await workspace.fs.readFile(uri);
    if (bytes.length > limit) throw Error('Use a dataset of at most 2 MiB.');
    return {
        action: 'opened',
        name: path.basename(uri.path),
        format: /\.(jsonl|ndjson)$/i.test(uri.path) ? 'jsonl' : /\.json$/i.test(uri.path) ? 'json' : 'yaml',
        text: Buffer.from(bytes).toString('utf8'),
    };
}
module.exports = { datasetFile };
