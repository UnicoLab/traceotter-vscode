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
// Cheap editor-side detection. The Python reader remains authoritative about topology.
// Ignore comments and quoted examples (including module docstrings), preserving offsets.
function detect(source) {
    const code = source.replace(
        /"""[\s\S]*?(?:"""|$)|\x27\x27\x27[\s\S]*?(?:\x27\x27\x27|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|#[^\n]*/g,
        (s) => ' '.repeat(s.length),
    );
    const decl =
        /\b(?:StateGraph|MessageGraph|GraphBuilder|create_agent|create_react_agent|create_deep_agent|create_swarm|create_supervisor|RunnableSequence|RunnableParallel|RunnableBranch|RunnableMap|RunnableLambda|new_graph)\s*\(|@\s*(?:\w+\.)?entrypoint\b|\bclass\s+\w+\s*\(\s*(?:\w+\.)*(?:BaseGraphAgent|GraphAgent|LangGraphAgent|ModelAgent|GapAgent|AgentExecutor)\b|\bclass\s+\w+Agent(?:Executor)?\s*[(:][\s\S]{0,3000}?\bdef\s+(?:run|execute|handle|invoke|ainvoke|__call__)\s*\(|\b\w+\s*=\s*\w+Agent\s*\(|\bdef\s+(?:build_graph|create_graph)\s*\([^)]*\)[^:]*:[\s\S]{0,800}?\.\s*add_node\b/.exec(
            code,
        );
    const imported =
        /^[ \t]*(?:from\s+|import\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*)((?:langgraph|langchain|deepagents)(?:_\w+)?|agentomatic|agents_hub)\b/m.exec(
            code,
        );
    if (!decl && !imported) return undefined;
    return {
        offset: decl?.index ?? imported.index + imported[0].lastIndexOf(imported[1]),
        framework: imported?.[1],
        declaration: !!decl,
    };
}

function rankFile(uri) {
    const name = path.basename(uri.fsPath);
    return /^(agent|graph|workflow|chain|builder)\.py$/.test(name)
        ? 0
        : /(?:agent|graph|workflow|chain)\w*\.py$/.test(name)
          ? 1
          : 2;
}

module.exports = { entries, detect, rankFile };
