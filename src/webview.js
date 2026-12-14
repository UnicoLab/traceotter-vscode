/* Adapted from FlowyML Studio's local webview loader (Apache-2.0). */
'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const vscode = require('vscode');

function page(ctx, web) {
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
    const asset = (name) => web.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
    const read = (name) => fs.readFileSync(ctx.asAbsolutePath('media/' + name), 'utf8');
    const nonce = crypto.randomBytes(18).toString('hex');
    // Only extension-owned HTML goes into the page. Python results travel as data.
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${web.cspSource}; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <link rel="stylesheet" href="${asset('studio.css')}"></head>
    <body>${read('icons.html')}${read('studio.html').replace('{{icon}}', asset('icon.png'))}
    <script nonce="${nonce}" src="${asset('app.js')}"></script></body></html>`;
}
module.exports = { page };
