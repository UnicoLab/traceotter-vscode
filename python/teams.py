"""Static projections for named agent teams. This module has no framework imports."""

import ast

FACTORIES = {
    "create_deep_agent": "Deep Agents",
    "create_swarm": "LangGraph Swarm",
    "create_supervisor": "LangGraph Supervisor",
}


def team(scope, expr, symbol, mode):
    graph = scope.new(symbol, expr, mode)
    graph["inferred"] = True
    graph["fields"] = [dict(name="messages", type="list[AnyMessage]")]
    if mode == "LangGraph Swarm":
        graph["fields"].append(dict(name="active_agent", type="str"))

    def get(obj, name):
        obj = scope.resolve(obj)
        if isinstance(obj, ast.Dict):
            return next(
                (v for k, v in zip(obj.keys, obj.values) if scope.string(k) == name),
                None,
            )
        if isinstance(obj, ast.Call):
            return next((kw.value for kw in obj.keywords if kw.arg == name), None)
        return None

    def items(node):
        value = scope.resolve(node)
        return value.elts if isinstance(value, (ast.Tuple, ast.List)) else []

    members = {}
    links = []

    def add(ref, role, default):
        spec = scope.resolve(ref)
        key = scope.string(get(spec, "name")) or default
        if key in members:
            return key
        prompt = scope.string(get(spec, "system_prompt")) or scope.string(
            get(spec, "prompt")
        )
        model = get(spec, "model")
        model_spec = scope.resolve(model)
        model_name = (
            scope.string(get(model_spec, "model"))
            or scope.string(get(model_spec, "model_name"))
            or scope.string(model)
        )
        if not model_name and isinstance(model_spec, ast.Call):
            model_name = ast.unparse(model_spec.func)
        tools = []
        for tool in items(get(spec, "tools")):
            value = scope.resolve(tool)
            if (
                isinstance(value, ast.Call)
                and scope.name(value.func) == "create_handoff_tool"
            ):
                target = scope.string(get(value, "agent_name"))
                if target:
                    links.append((key, target, "handoff"))
                    tools.append("transfer_to_" + target)
                    continue
            tools.append(
                tool.id if isinstance(tool, ast.Name) else scope.string(tool) or "tool"
            )
        row = dict(
            id=key,
            name=key,
            kind="subgraph",
            role=role,
            tools=tools,
            model=model_name,
            description=scope.string(get(spec, "description")) or role,
            reads=["messages"],
            writes=["messages"],
            prompts=[dict(role="system", text=prompt[:6000])] if prompt else [],
            file=str(scope.path),
            line=spec.lineno - 1,
            end=spec.end_lineno - 1,
        )
        graph["nodes"].append(row)
        members[key] = row
        return key

    swarm = mode == "LangGraph Swarm"
    deep = mode == "Deep Agents"
    home = None
    if not swarm:
        home = add(
            expr,
            "Lead" if deep else "Supervisor",
            "main"
            if deep
            else scope.string(get(expr, "supervisor_name")) or "supervisor",
        )
        if deep:
            graph["fields"].extend(
                [dict(name="todos", type="list"), dict(name="files", type="dict")]
            )
            members[home]["components"] = [
                kw.arg
                for kw in expr.keywords
                if kw.arg
                in (
                    "skills",
                    "backend",
                    "middleware",
                    "memory",
                    "permissions",
                    "checkpointer",
                    "store",
                    "interrupt_on",
                )
            ]
    children = get(expr, "subagents" if deep else "agents")
    if children is None and not deep and expr.args:
        children = expr.args[0]
    for i, ref in enumerate(items(children)):
        key = add(
            ref,
            "Subagent" if deep else "Member",
            ref.id if isinstance(ref, ast.Name) else "member_" + str(i + 1),
        )
        if home:
            links.extend(
                [(home, key, "task" if deep else "delegate"), (key, home, "return")]
            )
    if swarm:
        home = scope.string(get(expr, "default_active_agent"))
    if home in members:
        scope.edge(graph, "__start__", home, expr)
    for start, end, why in links:
        if start in members and end in members:
            scope.edge(graph, start, end, expr, why, why)
    for key in members:
        if swarm or key == home:
            scope.edge(graph, key, "__end__", expr, "finish", "finish")
    graph["team"] = dict(mode=mode, home=home, members=list(members))
    if not members or children is not None and not items(children):
        scope.issue(
            graph,
            "Team membership is dynamic. Load the runtime graph for its visible nodes.",
            expr.lineno - 1,
            "information",
        )
    return graph
