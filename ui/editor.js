import { get, el, button, pretty } from './common';
import { sample } from './model.cjs';
import { kind, record, field, seed, check, pathOf } from './schema.cjs';

function control(text, action, cls = 'link') {
    const b = button(text, action, cls);
    b.type = 'button';
    return b;
}
function error(e) {
    get('invalid').hidden = false;
    get('invalid').textContent = e.message;
}
function parse(text, path) {
    try {
        return JSON.parse(text);
    } catch (e) {
        throw Error(path + ' needs valid JSON. ' + e.message);
    }
}
function form(container, schema, value, partial, reportError) {
    // Read through closures to preserve the distinction between absent, false, zero and null.
    let budget = 180;
    function build(parent, name, model, initial, path, depth, remove) {
        const hint = field(model, initial);
        const value = initial === undefined ? seed(model) : initial;
        const type =
            --budget < 0 ||
            depth > 7 ||
            (initial && typeof initial === 'object' && Object.keys(initial).length > 100)
                ? 'json'
                : hint.type;
        const group = type === 'object' || type === 'array';
        const box = el('div', 'input-field');
        const head = el('div', 'field-head');
        const body = el('div', group ? 'field-body' : '');
        const fold =
            group && depth
                ? control(
                      '▾',
                      () => {
                          body.hidden = !body.hidden;
                          fold.setAttribute('aria-expanded', String(!body.hidden));
                          fold.textContent = body.hidden ? '▸' : '▾';
                      },
                      'fold-field',
                  )
                : null;
        if (fold) {
            fold.setAttribute('aria-label', 'Toggle ' + path);
            fold.setAttribute('aria-expanded', 'true');
            head.append(fold);
        }
        const label = el('strong', '', name);
        const tag = el('span', 'type-tag', hint.options ? 'choice' : group && hint.title ? hint.title : type);
        head.append(label, tag);
        if (hint.description) label.title = hint.description;
        const nullable = el('input');
        if (hint.nullable && !hint.options && type !== 'json') {
            nullable.type = 'checkbox';
            nullable.checked = value === null;
            const toggle = el('label', 'nullable');
            toggle.append(nullable, ' null');
            head.append(toggle);
            const toggleNull = () => {
                body.hidden = nullable.checked;
                if (fold) {
                    fold.hidden = nullable.checked;
                    fold.textContent = '▾';
                    fold.setAttribute('aria-expanded', 'true');
                }
            };
            nullable.onchange = toggleNull;
            toggleNull();
        }
        if (remove) {
            const b = control(
                '×',
                () => {
                    box.remove();
                    remove();
                },
                'remove-field',
            );
            b.setAttribute('aria-label', 'Remove ' + path);
            head.append(b);
        }
        if (depth || !group) box.append(head);
        box.append(body);
        parent.append(box);
        let read;
        if (group) {
            const list = type === 'array';
            const props = record(hint.properties);
            const rows = new Map();
            const contents = el('div');
            const tools = el('div', 'field-tools');
            body.append(contents, tools);
            const picker = el('select');
            picker.setAttribute('aria-label', 'Add field to ' + path);
            const refresh = () => {
                const keys = Object.keys(props).filter((k) => !rows.has(k));
                picker.replaceChildren(new Option(keys.length === 1 ? '+ ' + keys[0] : '+ Add field', ''));
                keys.forEach((k) => picker.append(new Option(k, k)));
                picker.hidden = !keys.length;
                head.querySelector('.type-tag').textContent = (hint.title || type) + ' · ' + rows.size;
            };
            let counter = 0;
            function add(k, item, required = false, focus = false) {
                const isKnown = Object.hasOwn(props, k);
                const sub = list ? hint.items : isKnown ? props[k] : hint.additionalProperties;
                const subPath = pathOf(path, k);
                const removeItem = required
                    ? null
                    : () => {
                          rows.delete(k);
                          if (list)
                              Array.from(contents.children).forEach(
                                  (row, i) => (row.querySelector('strong').textContent = '[' + i + ']'),
                              );
                          refresh();
                      };
                const input = build(
                    contents,
                    list ? '[' + rows.size + ']' : k,
                    sub,
                    item,
                    subPath,
                    depth + 1,
                    removeItem,
                );
                rows.set(k, input);
                if (focus) {
                    refresh();
                    contents.lastChild.querySelector('textarea,select,input:not([type=checkbox])')?.focus();
                }
            }
            if (list) {
                for (const item of value || []) add(counter++, item);
                tools.append(control('+ Add item', () => add(counter++, undefined, false, true)));
            } else {
                const obj = record(value);
                const required = new Set(!partial && Array.isArray(hint.required) ? hint.required : []);
                for (const k of new Set([...Object.keys(props), ...Object.keys(obj)])) {
                    if (required.has(k) || Object.hasOwn(obj, k))
                        add(k, Object.hasOwn(obj, k) ? obj[k] : undefined, required.has(k));
                }
                picker.onchange = () => {
                    if (picker.value) add(picker.value, undefined, false, true);
                };
                tools.append(picker);
                if (
                    !Object.keys(props).length ||
                    (hint.additionalProperties && hint.additionalProperties !== false)
                ) {
                    const keyName = el('input');
                    keyName.placeholder = 'Dictionary key';
                    keyName.setAttribute('aria-label', 'New key for ' + path);
                    const create = () => {
                        const k = keyName.value;
                        if (!k || rows.has(k)) {
                            reportError(Error('Choose a unique, nonempty key.'));
                            return;
                        }
                        keyName.value = '';
                        add(k, undefined, false, true);
                    };
                    keyName.onkeydown = (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            create();
                        }
                    };
                    tools.append(keyName, control('+ Key', create));
                }
            }
            refresh();
            read = (draft) =>
                list
                    ? Array.from(rows.values(), (fn) => fn(draft))
                    : Object.fromEntries(
                          [...rows].map(([k, fn]) => [k, fn(draft)]).filter(([, v]) => v !== undefined),
                      );
        } else {
            let input;
            if (type !== 'json' && (hint.options || type === 'boolean' || type === 'null')) {
                input = el('select');
                const choices = hint.options || (type === 'boolean' ? [true, false] : [null]);
                choices.forEach((v, i) => input.append(new Option(String(v), String(i))));
                input.selectedIndex = Math.max(0, choices.indexOf(value));
                read = () => choices[input.selectedIndex];
            } else if (type === 'integer' || type === 'number') {
                input = el('input');
                input.type = 'number';
                input.step = type === 'integer' ? '1' : 'any';
                if (hint.minimum != null) input.min = hint.minimum;
                if (hint.maximum != null) input.max = hint.maximum;
                input.placeholder =
                    hint.minimum != null && hint.maximum != null ? hint.minimum + ' – ' + hint.maximum : type;
                input.value = value ?? '';
                read = (draft) => {
                    if (!input.value && draft && !input.validity.badInput) return undefined;
                    if (!input.value || input.validity.badInput) throw Error(path + ' needs a number.');
                    return input.valueAsNumber;
                };
            } else {
                input = el('textarea');
                input.rows =
                    type === 'json' ? 3 : Math.min(5, Math.max(1, String(value || '').split('\n').length));
                input.value = type === 'json' ? (pretty(value) ?? '') : (value ?? '');
                input.spellcheck = false;
                input.placeholder =
                    type === 'json'
                        ? 'JSON value, e.g. "text", 42, true or {}'
                        : hint.description || 'Enter text';
                read = () => (type === 'json' ? parse(input.value, path) : input.value);
            }
            input.setAttribute('aria-label', path);
            if (hint.description) input.title = hint.description;
            body.append(input);
            if (hint.description) body.append(el('small', 'field-help', hint.description));
        }
        return (draft) => {
            if (nullable.checked) return null;
            try {
                const value = read(draft);
                return draft ? value : check(value, hint, path);
            } catch (e) {
                if (!box.querySelector('[aria-invalid=true]')) {
                    const invalid = box.querySelector('textarea,select,input');
                    invalid?.setAttribute('aria-invalid', 'true');
                    invalid?.focus();
                }
                throw e;
            }
        };
    }
    return build(container, 'Value', schema, value, '$', 0, null);
}

export function editor(id, schema, initial, mode, options = {}) {
    const raw = options.raw || get(id);
    const root = options.root || get(id + '-editor');
    const reportError = options.error || error;
    const heading = el('div', 'editor-heading');
    const content = el('div', 'fields');
    content.id = id + '-fields';
    const name = options.name || (id === 'input' ? 'Input' : 'Expected output');
    heading.append(el('strong', '', name));
    if (schema?.title) heading.append(el('span', 'model-name', schema.title));
    let read;
    const toggle = el('div', 'field-switch');
    const fields = control('Fields', () => switchTo('fields'), '');
    const json = control('JSON', () => switchTo('json'), '');
    fields.id = id + '-form';
    json.id = id + '-json';
    toggle.append(fields, json);
    if (schema?.inferred) heading.append(el('small', 'type-tag', 'Inferred keys'));
    heading.append(toggle);
    root.replaceChildren(heading, raw, content);
    raw.value = initial;
    function readValue(draft = false) {
        if (!raw.hidden) return parse(raw.value, name);
        const value = read(draft);
        if (value === undefined) throw Error(name + ' needs a value.');
        return value;
    }
    function switchTo(next) {
        try {
            if (!options.error) get('invalid').hidden = true;
            const toFields = next === 'fields';
            if (read && raw.hidden && toFields) return;
            if (toFields) {
                const value = parse(raw.value, name);
                if (raw.value.length > 65000)
                    throw Error('Use JSON for values larger than 65,000 characters.');
                content.replaceChildren();
                read = form(content, schema, value, options.partial ?? id === 'expected', reportError);
            } else if (read && raw.hidden) raw.value = pretty(readValue(true));
            fields.setAttribute('aria-pressed', String(toFields));
            json.setAttribute('aria-pressed', String(!toFields));
            raw.hidden = toFields;
            content.hidden = !toFields;
        } catch (e) {
            reportError(e);
        }
    }
    raw.hidden = false;
    switchTo(
        mode ||
            (initial.length < 65001 &&
            (schema?.type || schema?.properties || schema?.enum || initial !== '{}')
                ? 'fields'
                : 'json'),
    );
    return {
        read: readValue,
        mode: () => (raw.hidden ? 'fields' : 'json'),
        focus: () =>
            (raw.hidden ? content.querySelector('textarea,input:not([type=checkbox]),select') : raw)?.focus(),
    };
}

// Drafts and expected outputs stay inside this webview, keyed by runnable.
export function cases() {
    const drafts = new Map();
    let input, expected, current, graph;
    function compare() {
        get('expected-editor').hidden = get('comparison').hidden = !get('compare').checked;
    }
    get('compare').onchange = compare;
    get('request').oninput = (e) => {
        get('invalid').hidden = true;
        e.target.removeAttribute('aria-invalid');
    };
    function open(target, source, baseline) {
        current = target;
        graph = source;
        const draft = drafts.get(target);
        const expectedText =
            baseline !== undefined
                ? pretty(baseline)
                : (draft?.expected ??
                  pretty(
                      seed(source?.outputs) ??
                          (['number', 'integer'].includes(source?.outputs?.type) ? 0 : {}),
                  ));
        input = editor('input', source?.inputs, draft?.input ?? sample(source), draft?.inputMode);
        expected = editor(
            'expected',
            source?.outputs,
            expectedText,
            baseline !== undefined ? 'fields' : draft?.expectedMode,
        );
        get('config').value = draft?.config ?? '{}';
        get('interactive').checked = draft?.interactive ?? source?.schema === 'Approval';
        get('compare').checked = baseline !== undefined || !!draft?.enabled;
        get('comparison').value = baseline !== undefined ? 'exact' : (draft?.comparison ?? 'subset');
        compare();
    }
    function collect(target) {
        if (current !== target) throw Error('Review the input for the selected target.');
        const payload = input.read();
        const enabled = get('compare').checked;
        const subset = get('comparison').value === 'subset';
        const value = enabled ? expected.read() : undefined;
        if (enabled && subset && kind(value) === 'object' && !Object.keys(value).length)
            throw Error('Choose a field to compare or use Exact match for an empty object.');
        drafts.set(target, {
            input: pretty(payload),
            inputMode: input.mode(),
            expected: enabled ? pretty(value) : drafts.get(target)?.expected,
            expectedMode: expected.mode(),
            enabled,
            comparison: get('comparison').value,
            config: get('config').value,
            interactive: get('interactive').checked,
        });
        return {
            input: payload,
            expectation: enabled ? { value, subset } : null,
            schema: graph?.inputs?.title,
        };
    }
    return {
        open,
        collect,
        restore(c) {
            drafts.set(c.target, {
                input: pretty(c.input),
                inputMode: 'json',
                expected: c.expectation ? pretty(c.expectation.value) : undefined,
                expectedMode: 'json',
                enabled: !!c.expectation,
                comparison: c.expectation?.subset ? 'subset' : 'exact',
                config: pretty(c.config),
                interactive: false,
            });
        },
        focus: () => input.focus(),
        has: (target) => current === target,
        reset: () => {
            drafts.clear();
            current = null;
            input = expected = graph = null;
        },
    };
}
