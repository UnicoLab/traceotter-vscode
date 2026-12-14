'use strict';
const path = require('node:path');
const formats = { yaml: ['yaml', 'yml'], json: ['json'] };
const limit = 2 * 1024 * 1024;

// Native pickers are the only source of file paths. A webview cannot select an arbitrary file.
async function datasetFile(vscode, folder, request) {
    const { window, workspace, Uri } = vscode;
    const save = request.action === 'save';
    if (save) {
        if (
            !Object.hasOwn(formats, request.format) ||
            typeof request.text !== 'string' ||
            !request.text ||
            Buffer.byteLength(request.text) > limit
        )
            throw Error('Select YAML or JSON and keep the dataset within 2 MiB.');
        const uri = await window.showSaveDialog({
            defaultUri: Uri.joinPath(folder, 'agent.traceotter.' + request.format),
            filters: { 'TraceOtter dataset': formats[request.format] },
            saveLabel: 'Save dataset',
            title: 'Save reviewed inputs and expectations',
        });
        if (!uri) return null;
        if (!formats[request.format].includes(path.extname(uri.path).slice(1).toLowerCase()))
            throw Error('Use an extension matching the selected format.');
        if (workspace.textDocuments.some((d) => d.uri.toString() === uri.toString() && d.isDirty))
            throw Error('Save or revert the open editor before replacing this file.');
        await workspace.fs.writeFile(uri, Buffer.from(request.text, 'utf8'));
        return { action: 'saved', name: path.basename(uri.path) };
    }
    if (request.action !== 'open') throw Error('Unknown file action.');
    const [uri] =
        (await window.showOpenDialog({
            defaultUri: folder,
            canSelectMany: false,
            filters: { 'TraceOtter datasets': ['yaml', 'yml', 'json'] },
            openLabel: 'Review dataset',
        })) || [];
    if (!uri) return null;
    if (!/\.(ya?ml|json)$/i.test(uri.path)) throw Error('Select a YAML or JSON dataset.');
    if ((await workspace.fs.stat(uri)).size > limit) throw Error('Use a dataset of at most 2 MiB.');
    const bytes = await workspace.fs.readFile(uri);
    if (bytes.length > limit) throw Error('Use a dataset of at most 2 MiB.');
    return {
        action: 'opened',
        name: path.basename(uri.path),
        format: /\.json$/i.test(uri.path) ? 'json' : 'yaml',
        text: Buffer.from(bytes).toString('utf8'),
    };
}
module.exports = { datasetFile };
