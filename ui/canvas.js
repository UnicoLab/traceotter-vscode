import { Graph, layout } from '@dagrejs/dagre';
import { get, el, endpoint, glyph, icon, duration } from './common';
import { traceFor } from './model.cjs';

const stage = get('stage'),
    canvas = get('canvas');
const ns = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, parent) {
    const e = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, value);
    parent.append(e);
    return e;
}

function path(points) {
    const p = points;
    let out = 'M ' + p[0].x + ' ' + p[0].y;
    for (let i = 1; i < p.length - 1; i++) {
        const a = p[i],
            b = p[i + 1];
        out += ' Q ' + a.x + ' ' + a.y + ' ' + (a.x + b.x) / 2 + ' ' + (a.y + b.y) / 2;
    }
    const last = p.at(-1);
    return out + ' L ' + last.x + ' ' + last.y;
}

function arrange(graph, horizontal) {
    const g = new Graph({ multigraph: true }).setGraph({
        rankdir: horizontal ? 'LR' : 'TB',
        nodesep: 40,
        ranksep: horizontal ? 52 : 32,
        edgesep: 20,
        marginx: 18,
        marginy: 12,
    });
    // Internal identifiers also support user node names such as "constructor".
    const ids = new Map(graph.nodes.map((n, i) => [n.id, 'node_' + i]));
    for (const n of graph.nodes) {
        const small = endpoint(n);
        g.setNode(ids.get(n.id), { width: small ? 98 : 202, height: small ? 32 : 62, data: n });
    }
    graph.edges.forEach((edge, i) => {
        const label = edge.label || '';
        if (!ids.has(edge.from) || !ids.has(edge.to)) return;
        g.setEdge(
            ids.get(edge.from),
            ids.get(edge.to),
            {
                data: edge,
                width: label ? Math.min(150, Math.max(47, label.length * 7 + 18)) : 0,
                height: label ? 20 : 0,
                labelpos: 'c',
                weight: edge.conditional ? 1 : 3,
            },
            String(i),
        );
    });
    layout(g);
    return { nodes: g.nodes().map((k) => g.node(k)), edges: g.edges().map((k) => g.edge(k)), ...g.graph() };
}

export class Canvas {
    constructor(select) {
        this.select = select;
        this.cards = new Map();
        this.zoom = 1;
        this.x = this.y = 0;
        this.auto = true;
        get('fit').onclick = () => this.fit();
        get('zoom').onclick = () => this.scale(1);
        get('minus').onclick = () => this.scale(this.zoom / 1.2);
        get('plus').onclick = () => this.scale(this.zoom * 1.2);
        get('direction').onclick = () => {
            this.manual = !this.horizontal;
            this.draw(this.graph);
        };
        new ResizeObserver(() => {
            if (this.graph && this.manual == null && this.horizontal !== this.orientation())
                this.draw(this.graph);
            else if (this.auto) this.fit();
        }).observe(canvas);
        canvas.addEventListener(
            'wheel',
            (e) => {
                e.preventDefault();
                const r = canvas.getBoundingClientRect();
                this.scale(this.zoom * Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top);
            },
            { passive: false },
        );
        canvas.onpointerdown = (e) => {
            if (e.button !== 0 || e.target.closest('button')) return;
            canvas.setPointerCapture(e.pointerId);
            const left = this.x - e.clientX,
                top = this.y - e.clientY;
            canvas.onpointermove = (p) => {
                this.auto = false;
                this.x = left + p.clientX;
                this.y = top + p.clientY;
                this.transform();
            };
        };
        canvas.onlostpointercapture = () => (canvas.onpointermove = null);
        get('find').oninput = () => this.search();
        get('find').onkeydown = (e) => {
            if (e.key === 'Enter' && this.matches?.length) {
                const i = this.matches.indexOf(this.selected);
                const next =
                    this.matches[(i + (e.shiftKey ? -1 : 1) + this.matches.length) % this.matches.length];
                this.select(next, true);
            }
        };
    }

    orientation() {
        if ((this.graph?.kind === 'Architecture' || this.graph?.callGraph) && this.graph.nodes.length >= 5)
            return canvas.clientHeight > canvas.clientWidth * 0.6;
        return canvas.clientWidth > canvas.clientHeight * 1.55 && canvas.clientWidth > 580;
    }
    transform() {
        stage.style.transform = 'translate(' + this.x + 'px,' + this.y + 'px) scale(' + this.zoom + ')';
        get('zoom').textContent = Math.round(this.zoom * 100) + '%';
    }
    fit() {
        if (!this.layout) return;
        this.auto = true;
        const { width, height } = this.layout;
        const w = canvas.clientWidth,
            h = canvas.clientHeight - 24;
        if (!w || h <= 0) return;
        this.zoom = Math.min(w / width, h / height, 1.18);
        this.x = (w - this.zoom * width) / 2;
        this.y = (h - this.zoom * height) / 2 + 4;
        this.transform();
    }
    scale(ratio, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
        this.auto = false;
        const z = Math.min(3, Math.max(0.08, ratio));
        this.x = x - ((x - this.x) * z) / this.zoom;
        this.y = y - ((y - this.y) * z) / this.zoom;
        this.zoom = z;
        this.transform();
    }
    reveal(id) {
        const item = this.cards.get(id);
        if (!item) return;
        const { x, y, width, height } = item.box;
        const cx = this.x + x * this.zoom,
            cy = this.y + y * this.zoom;
        const half = (width * this.zoom) / 2 + 12;
        if (
            this.zoom < 0.65 ||
            cx < half ||
            cx > canvas.clientWidth - half ||
            cy < (height * this.zoom) / 2 ||
            cy > canvas.clientHeight - (height * this.zoom) / 2
        ) {
            this.auto = false;
            this.zoom = Math.max(0.85, this.zoom);
            this.x = canvas.clientWidth / 2 - x * this.zoom;
            this.y = canvas.clientHeight / 2 - y * this.zoom;
            this.transform();
        }
    }
    draw(graph) {
        this.graph = graph;
        this.cards.clear();
        this.wires = [];
        stage.replaceChildren();
        const empty = !graph?.nodes.length;
        get('empty').hidden = !empty;
        get('legend').hidden = empty;
        get('counts').textContent = empty
            ? ''
            : graph.nodes.filter((n) => !endpoint(n)).length + ' nodes · ' + graph.edges.length + ' edges';
        if (empty) {
            this.layout = null;
            return;
        }
        this.horizontal = this.manual ?? this.orientation();
        this.layout = arrange(graph, this.horizontal);
        const { nodes, edges, width, height } = this.layout;
        const drawing = svg('svg', { width, height, 'aria-hidden': 'true', class: 'drawing' }, stage);
        const defs = svg('defs', {}, drawing);
        for (const type of ['plain', 'route', 'active']) {
            const m = svg(
                'marker',
                {
                    id: type,
                    viewBox: '0 0 10 10',
                    refX: 9,
                    refY: 5,
                    markerWidth: 6.5,
                    markerHeight: 6.5,
                    orient: 'auto-start-reverse',
                },
                defs,
            );
            svg('path', { d: 'M0 0 10 5 0 10 2.5 5Z', class: type }, m);
        }
        for (const edge of edges) {
            const data = edge.data;
            const line = svg(
                'path',
                { d: path(edge.points), class: 'edge' + (data.conditional ? ' conditional' : '') },
                drawing,
            );
            const title = svg('title', {}, line);
            title.textContent = [data.from, '→', data.to, data.via, data.label].filter(Boolean).join(' ');
            const beam = svg('path', { d: path(edge.points), class: 'beam', pathLength: '100' }, drawing);
            const wire = { data, line, beam };
            this.wires.push(wire);
            if (data.label) {
                const chip = el('button', 'label' + (data.conditional ? ' conditional' : ''), data.label);
                chip.style.left = edge.x + 'px';
                chip.style.top = edge.y + 'px';
                chip.style.maxWidth = edge.width + 'px';
                wire.label = chip;
                chip.title = title.textContent;
                chip.onclick = () => this.select(data.to, true);
                stage.append(chip);
            }
        }
        for (const box of nodes) {
            const { data: n, width: w, height: h, x, y } = box;
            const card = el('button', 'node ' + n.kind);
            card.dataset.id = n.id;
            card.title = n.path || (n.id.includes(':') ? n.id : n.name);
            Object.assign(card.style, {
                left: x - w / 2 + 'px',
                top: y - h / 2 + 'px',
                width: w + 'px',
                height: h + 'px',
            });
            const badge = el('span', 'symbol');
            const type = /rerank/i.test(n.name)
                ? 'rerank'
                : /chunk|split_/i.test(n.name)
                  ? 'chunks'
                  : /^search$|retrieve/i.test(n.name)
                    ? 'retriever'
                    : n.kind;
            if (type !== n.kind) card.classList.add('kind-' + type);
            badge.append(icon(type === 'rerank' ? 'model' : type === 'chunks' ? 'logs' : glyph(type)));
            const text = el('span', 'node-text');
            const title = el('strong', '', n.id.includes(':') ? n.id.replaceAll(':', ' › ') : n.name);
            if (n.name.includes('Middleware.'))
                title.textContent = n.name.split('Middleware.')[0].replace(/^_/, '');
            if (n.role) card.classList.add('member');
            const info = el('small');
            text.append(title);
            if (!endpoint(n)) text.append(info);
            const mark = el('span', 'mark');
            card.append(badge, text, mark);
            card.onclick = () => this.select(n.id);
            card.onkeydown = (e) => {
                if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
                const fwd = ['ArrowDown', 'ArrowRight'].includes(e.key);
                const next = graph.edges.find((link) => (fwd ? link.from : link.to) === n.id);
                if (next) {
                    const id = fwd ? next.to : next.from;
                    this.select(id, true);
                    this.cards.get(id)?.card.focus({ preventScroll: true });
                    e.preventDefault();
                }
            };
            stage.append(card);
            this.cards.set(n.id, { card, box, info, mark, type });
        }
        this.search();
        this.highlight(this.selected, this.field, this.calls || []);
        this.fit();
    }
    search() {
        const query = get('find').value.trim().toLowerCase();
        this.matches = [];
        for (const [
            id,
            {
                card,
                box: { data: n },
            },
        ] of this.cards) {
            const hit =
                query &&
                [
                    n.name,
                    n.path || '',
                    n.subtitle || '',
                    ...(n.calls || []),
                    n.kind,
                    ...(n.reads || []),
                    ...(n.writes || []),
                    ...(n.tools || []),
                    ...(n.prompts?.map((p) => p.text) || []),
                ]
                    .join(' ')
                    .toLowerCase()
                    .includes(query);
            if (hit) this.matches.push(id);
            card.classList.toggle('no-match', !!query && !hit);
        }
        if (query && this.graph?.allNodes) {
            this.matches = this.graph.allNodes
                .filter((n) =>
                    [n.name, n.kind, n.subtitle, ...(n.calls || [])].join(' ').toLowerCase().includes(query),
                )
                .map((n) => n.id);
        }
        get('matches').textContent = query ? this.matches.length : '';
    }
    focus(id) {
        const card = this.cards.get(id)?.card;
        if (
            !card ||
            matchMedia('(prefers-reduced-motion: reduce)').matches ||
            document.body.classList.contains('vscode-reduce-motion')
        )
            return;
        card.getAnimations()
            .filter((a) => a.id === 'focus')
            .forEach((a) => a.cancel());
        card.animate(
            [
                { transform: 'scale(1)' },
                { transform: 'scale(.966)', offset: 0.18 },
                { transform: 'scale(1.05)', offset: 0.58 },
                { transform: 'scale(1)' },
            ],
            { duration: 380, easing: 'cubic-bezier(.25,.65,.3,1)', id: 'focus' },
        );
        get('details').animate(
            [
                { opacity: 0.55, transform: 'translateY(5px)' },
                { opacity: 1, transform: 'none' },
            ],
            { duration: 195, easing: 'ease-out' },
        );
        for (const wire of this.wires) {
            if (wire.data.from === id || wire.data.to === id)
                wire.beam.animate(
                    [
                        { strokeDashoffset: '12', opacity: 0 },
                        { opacity: 1, offset: 0.12 },
                        { opacity: 1, offset: 0.85 },
                        { strokeDashoffset: '-100', opacity: 0 },
                    ],
                    { duration: 630, delay: wire.data.from === id ? 115 : 0, easing: 'ease-in-out' },
                );
        }
    }
    highlight(selected, field, calls, seen = this.seen || new Set(), replay, paused = false) {
        this.seen = seen;
        const live = new Set(calls.filter((c) => c.duration == null).map((c) => c.node));
        if (replay) live.add(replay);
        this.selected = selected;
        this.field = field;
        this.calls = calls;
        for (const [
            id,
            {
                card,
                box: { data: n },
                info,
                mark,
                type,
            },
        ] of this.cards) {
            card.setAttribute('aria-pressed', String(selected === id));
            const reads = n.reads?.includes(field),
                writes = n.writes?.includes(field);
            card.classList.toggle('faded', !!field && !reads && !writes);
            const visits = traceFor(calls, id);
            const last = visits.at(-1);
            card.classList.toggle(
                'unvisited',
                !last &&
                    calls.length > 0 &&
                    this.graph.kind === 'LangGraph' &&
                    !endpoint(n) &&
                    id !== selected,
            );
            card.classList.toggle('running', live.has(id));
            card.classList.toggle('playing', id === replay);
            card.classList.toggle('failed', !!last?.error);
            mark.replaceChildren();
            if (last && !live.has(id) && !last.error && last.duration != null) mark.append(icon('check'));
            if (last?.error) mark.append('!');
            const summary = last
                ? (visits.length > 1 ? visits.length + ' visits · ' : '') +
                  (last.error
                      ? 'Failed'
                      : last.duration == null
                        ? paused
                            ? 'Paused'
                            : 'Running…'
                        : duration(last.duration))
                : [
                      n.kind === 'function' ? 'Python' : n.kind[0].toUpperCase() + n.kind.slice(1),
                      n.writes?.length
                          ? n.writes.length + (n.writes.length === 1 ? ' output' : ' outputs')
                          : n.tools?.length
                            ? n.tools.length + (n.tools.length === 1 ? ' tool' : ' tools')
                            : '',
                  ]
                      .filter(Boolean)
                      .join(' · ');
            const model = calls.find((c) => c.node === id && c.kind === 'model');
            const technical =
                n.subtitle ||
                n.role ||
                (type === 'rerank'
                    ? 'Rerank'
                    : type === 'chunks'
                      ? 'Preprocessing'
                      : type === 'retriever'
                        ? 'Retrieval'
                        : '') ||
                n.model ||
                model?.model ||
                model?.name ||
                n.name.split('Middleware.')[1];
            info.textContent =
                field && (reads || writes)
                    ? [reads ? 'Reads' : '', writes ? 'Writes' : ''].filter(Boolean).join(' + ') + ' ' + field
                    : !last && technical
                      ? technical
                      : summary;
        }
        for (const { data, line, beam, label } of this.wires || []) {
            const taken = seen.has(data);
            line.classList.toggle('taken', taken);
            label?.classList.toggle('taken', taken);
            beam.classList.toggle('flowing', live.has(data.to) && (!data.conditional || taken));
            const active = selected && (data.from === selected || data.to === selected);
            line.classList.toggle('active', !!active);
            line.setAttribute(
                'marker-end',
                'url(#' + (active || taken ? 'active' : data.conditional ? 'route' : 'plain') + ')',
            );
        }
    }
}
