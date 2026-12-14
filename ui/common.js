export const get = (id) => document.getElementById(id);
export function el(tag, cls = '', text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = String(text);
    return node;
}
export function icon(name) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('class', 'icon');
    node.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(node.namespaceURI, 'use');
    use.setAttribute('href', '#i-' + name);
    node.append(use);
    return node;
}
export function button(text, action, cls = '', glyph) {
    const node = el('button', cls, text);
    node.type = 'button';
    if (glyph) node.prepend(icon(glyph));
    node.onclick = action;
    return node;
}
export const endpoint = (n) => n.kind === 'input' || n.kind === 'output';
export const glyph = (kind) =>
    ({
        function: 'step',
        parser: 'logs',
        retriever: 'search',
        router: 'branch',
        parallel: 'branch',
        subgraph: 'graph',
        unknown: 'branch',
        root: 'graph',
        chain: 'activity',
        node: 'step',
    })[kind] || kind;
export const duration = (ms) =>
    ms == null
        ? '…'
        : ms >= 1000
          ? (ms / 1000).toFixed(2) + ' s'
          : (ms < 10 ? Number(ms.toFixed(2)) : Math.round(ms)) + ' ms';
export const key = (g) => (g ? g.target || g.symbol + (g.factory ? '()' : '') : '');
export const pretty = (v) => JSON.stringify(v, null, 2);
