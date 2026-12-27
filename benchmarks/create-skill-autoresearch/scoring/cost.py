#!/usr/bin/env python3
"""cost.py <run-dir>... [--compare PREFIX=PREFIX] [--json] — what each build spent (criterion 17).

Cost units approximate dollars in units of one fresh input token, so runs on different models compare
within a cell (same model) without a price table:

    units = input + 1.25 * cache_creation_input + 0.1 * cache_read_input + 5 * output

summed over every Claude session jsonl under <run-dir>/home/.claude/projects/ (builder, subagents and
any executor sessions the build launched), plus the plugin-eval gate's own reported cost, which runs
outside those sessions: work/evaluation/plugin-eval.json `costUsd` divided by the model's input price
per token (PRICE_PER_MTOK below; the gate model is the build's executor model, read from gate.json).

Per build it reports units by session class:
  builder     the build's main session (project dir ending in -ws or -work)
  subagents   sessions under any project's subagents/ directory (panel roles, research, ...)
  executors   every other session: run-case.sh / evaluate.sh executors started under HOME
  gate_plugin the plugin-eval gate's costUsd, converted

Each API call counts once. Claude Code writes one jsonl line per content block (thinking, text, tool_use), each
repeating the whole message's usage, so a line whose (message.id, requestId) pair was already counted in that file
is skipped; a line without either id still counts. Before this, a 2-3 block message counted 2-3 times.

--recompute prints, per run, the per-line (old) and deduplicated totals and their ratio, so a comparison written
with the old meter (results/costs.csv) can be re-derived; with --compare the comparison uses the deduplicated
totals:
    python3 scoring/cost.py runs/r18-* runs/n10-* --recompute --compare r18-=n10-

HOST=agy builds (Gemini via Google's Antigravity CLI; meta.json "host": "agy", or an agy-usage.jsonl in the run dir)
leave no Claude session logs. Their units are

    units = input + 0.1 * cache_read + 5 * (output + thinking)

over agy's usage fields (input_tokens, cache_read_tokens, output_tokens, thinking_tokens; input_tokens excludes
the cache reads, which agy reports apart). agy does not say whether thinking_tokens is inside output_tokens, so
thinking may be counted twice; the formula is the same for every agy build, and comparisons stay inside one
task x model cell, so a constant over-weight does not move a comparison. The classes come from:
  builder     the DONE agent_response steps of the builder's own conversation in transcript.txt (agy -p
              --output-format stream-json; one step per model call, summing exactly to its result event's usage)
  subagents   the conversations the builder's invoke_subagent steps name (DONE `subagent` steps in the stream:
              subagent_info.subagents[].conversation_id). agy streams only the builder's own steps, so their usage
              is read from each one's log under the run's HOME, brain/<id>/.system_generated/logs/transcript.jsonl
              (one line per model call with input_tokens, cache_read_tokens, output_tokens; checked against a
              builder conversation, those three match its stream usage exactly). That log records no thinking
              tokens, so a subagent's thinking is not counted. Steps of any other conversation in the stream count
              here too. A subagent's own subagents are not followed.
  executors   every nested `agy -p` the build ran (executors, judges, manual gate runs): agy-usage.jsonl, one usage
              record per call, written by the build's agy shim (arms/agy-shim.sh)
  gate_plugin always 0 (no plugin eval on agy; the gate runs in manual mode through the shim)
--agy-tokens <run-dir> prints the token sums run-arm.sh records for an agy build (input_total = input + cache_read,
output_tokens = output + thinking, all three classes; agy_<field> holds each raw sum).

Not counted: executor calls made straight to an API with curl or an SDK (they leave no session jsonl).
They are the same kind of call in every arm, so cell comparisons stay like-for-like; report them apart
if a factory starts relying on them.

--compare A=B prints, per task x model cell, the median units of run-id prefix A against prefix B with
B's own run-to-run spread (max - min of B's runs) and whether median(A) <= median(B) + that spread
(criterion 17, Amendment 4a; a spread pooled over both arms would let A's own outliers widen the bar):
    python3 scoring/cost.py runs/u-* runs/m-* --compare u-=m- --arms factory-v030=factory-v021
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from pathlib import Path

WEIGHTS = {"input_tokens": 1.0, "cache_creation_input_tokens": 1.25,
           "cache_read_input_tokens": 0.1, "output_tokens": 5.0}
# Gemini on agy: fresh input 1, cache read 0.1, output and thinking 5 (see the docstring).
AGY_WEIGHTS = {"input_tokens": 1.0, "cache_read_tokens": 0.1, "output_tokens": 5.0, "thinking_tokens": 5.0}
# USD per million fresh input tokens, used only to convert plugin-eval's costUsd into units.
PRICE_PER_MTOK = {"haiku": 1.0, "sonnet": 3.0, "opus": 5.0}
CLASSES = ("builder", "subagents", "executors", "gate_plugin")


def session_units(path: Path, dedupe: bool = True) -> tuple[float, int]:
    """(units, API calls) in one session jsonl; with `dedupe`, each (message.id, requestId) once."""
    units, calls, seen = 0.0, 0, set()
    with path.open(errors="replace") as fh:
        for line in fh:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            message = event.get("message")
            usage = message.get("usage") if isinstance(message, dict) else None
            if not isinstance(usage, dict):
                continue
            key = (message.get("id"), event.get("requestId"))
            if dedupe and all(key):
                if key in seen:
                    continue
                seen.add(key)
            calls += 1
            units += sum(w * (usage.get(k) or 0) for k, w in WEIGHTS.items())
    return units, calls


def _workspace(run: Path) -> Path:
    return run / "ws" if (run / "ws").is_dir() else run / "work"


def _price(model: str | None) -> float | None:
    for family, price in PRICE_PER_MTOK.items():
        if model and family in model:
            return price / 1e6
    return None


def gate_plugin_units(run: Path) -> float:
    evaluation = _workspace(run) / "work" / "evaluation"
    # plugin-eval.<n>.prev.json (older: plugin-eval.prev.json) keeps each run a re-gate replaced; all were paid for.
    cost = 0.0
    for artifact in sorted(evaluation.glob("plugin-eval*.json")):
        try:
            cost += float(json.loads(artifact.read_text())["costUsd"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
    if not cost:
        return 0.0
    try:
        model = json.loads((evaluation / "gate.json").read_text()).get("model")
    except (OSError, ValueError):
        model = None
    price = _price(model) or _price(run.name) or PRICE_PER_MTOK["haiku"] / 1e6
    return cost / price


def agy_units(usage: object) -> float:
    return sum(w * (usage.get(k) or 0) for k, w in AGY_WEIGHTS.items()) if isinstance(usage, dict) else 0.0


def is_agy(run: Path) -> bool:
    if (run / "agy-usage.jsonl").is_file():
        return True
    try:
        return json.loads((run / "meta.json").read_text()).get("host") == "agy"
    except (OSError, ValueError, AttributeError):
        return False


def agy_stream_steps(transcript: Path) -> tuple[str | None, dict[str, list[dict]]]:
    """(the builder's conversation id, usage per DONE agent_response step by conversation) from an agy stream-json
    transcript. A step reported DONE twice counts once (keyed by conversation and step_index). With no step usage at
    all, the result event's usage stands in for the builder's conversation."""
    main, steps, result = None, {}, None
    for line in open(transcript, errors="replace") if transcript.is_file() else []:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("event") == "init":
            main = main or event.get("conversation_id")
        elif event.get("event") == "result" and isinstance(event.get("result"), dict):
            result = event["result"]
        elif event.get("event") == "step_update":
            step = event.get("step_update") or {}
            if (step.get("state") == "DONE" and step.get("step_type") == "agent_response"
                    and isinstance(step.get("usage"), dict)):
                conv = step.get("conversation_id") or ""
                main = main or conv
                steps.setdefault(conv, {})[step.get("step_index", len(steps.get(conv, {})))] = step["usage"]
    if not steps and result and isinstance(result.get("usage"), dict):
        main = main or result.get("conversation_id") or ""
        steps[main] = {0: result["usage"]}
    return main, {conv: list(by_index.values()) for conv, by_index in steps.items()}


def agy_subagent_ids(transcript: Path) -> list[str]:
    """Conversation ids of the subagents the builder invoked (DONE `subagent` steps), in order, once each."""
    ids: list[str] = []
    for line in open(transcript, errors="replace") if transcript.is_file() else []:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        step = event.get("step_update") if isinstance(event, dict) and event.get("event") == "step_update" else None
        if not isinstance(step, dict) or step.get("state") != "DONE" or step.get("step_type") != "subagent":
            continue
        for agent in (step.get("subagent_info") or {}).get("subagents") or []:
            conv = agent.get("conversation_id") if isinstance(agent, dict) else None
            if isinstance(conv, str) and conv and conv not in ids:
                ids.append(conv)
    return ids


def agy_brain_usages(run: Path, conv: str) -> list[dict]:
    """Per-call usage from one agy conversation's log under the run's HOME (no thinking tokens recorded there)."""
    if "/" in conv or conv.startswith("."):
        return []
    path = run / "home" / ".gemini" / "antigravity-cli" / "brain" / conv / ".system_generated" / "logs" / "transcript.jsonl"
    out = []
    for line in open(path, errors="replace") if path.is_file() else []:
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(entry, dict) and any(k in entry for k in ("input_tokens", "cache_read_tokens", "output_tokens")):
            out.append({k: entry.get(k) or 0 for k in ("input_tokens", "cache_read_tokens", "output_tokens")})
    return out


def agy_executor_usages(run: Path) -> list[dict]:
    path = run / "agy-usage.jsonl"
    out = []
    for line in path.read_text(errors="replace").splitlines() if path.is_file() else []:
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(record, dict) and isinstance(record.get("usage"), dict):
            out.append(record["usage"])
    return out


def agy_build_cost(run: Path) -> dict:
    out = {c: 0.0 for c in CLASSES} | {"calls": 0, "sessions": 0}
    main, steps = agy_stream_steps(run / "transcript.txt")
    for conv in agy_subagent_ids(run / "transcript.txt"):
        if conv not in steps:
            steps[conv] = agy_brain_usages(run, conv)
    for conv, usages in steps.items():
        out["builder" if conv == main else "subagents"] += sum(agy_units(u) for u in usages)
        out["calls"] += len(usages)
        out["sessions"] += 1
    executors = agy_executor_usages(run)
    out["executors"] = sum(agy_units(u) for u in executors)
    out["calls"] += len(executors)
    out["sessions"] += len(executors)
    out["gate_plugin"] = gate_plugin_units(run)
    out["total"] = sum(out[c] for c in CLASSES)
    return out


def agy_tokens(run: Path) -> dict:
    _, steps = agy_stream_steps(run / "transcript.txt")
    usages = [u for group in steps.values() for u in group]
    usages += [u for conv in agy_subagent_ids(run / "transcript.txt") if conv not in steps
               for u in agy_brain_usages(run, conv)]
    usages += agy_executor_usages(run)
    total = {k: sum(int(u.get(k) or 0) for u in usages) for k in AGY_WEIGHTS}
    return {"input_total": total["input_tokens"] + total["cache_read_tokens"],
            "output_tokens": total["output_tokens"] + total["thinking_tokens"],
            **{f"agy_{k}": v for k, v in total.items()}, "api_calls": len(usages),
            "source": "agy-stream+shim"}


def build_cost(run: Path, dedupe: bool = True) -> dict:
    if is_agy(run):
        return agy_build_cost(run)
    out = {c: 0.0 for c in CLASSES} | {"calls": 0, "sessions": 0}
    projects = run / "home" / ".claude" / "projects"
    if projects.is_dir():
        for project in projects.iterdir():
            if not project.is_dir():
                continue
            is_builder = bool(re.search(r"-(ws|work)$", project.name))
            for path in project.rglob("*.jsonl"):
                units, calls = session_units(path, dedupe)
                cls = "subagents" if "subagents" in path.parts else ("builder" if is_builder else "executors")
                out[cls] += units
                out["calls"] += calls
                out["sessions"] += 1
    out["gate_plugin"] = gate_plugin_units(run)
    out["total"] = sum(out[c] for c in CLASSES)
    return out


def _cell(run_id: str) -> tuple[str, str, str] | None:
    """(prefix, task, model) from ids such as u-t2-factory-v030-haiku-3 or m-t1-bare-sonnet-2."""
    m = re.match(r"^([a-z][a-z0-9]*-)(t\d)-(.+)-(sonnet56|opus56|sonnet|haiku|opus|neon|hydrogen)-\d+(?:-retry)?$", run_id)
    return (m.group(1), m.group(2) + "|" + m.group(3), m.group(4)) if m else None


def compare(results: dict[str, dict], a: str, b: str, arm_map: dict[str, str]) -> list[dict]:
    rows = []
    cells: dict[tuple[str, str], dict[str, list[float]]] = {}
    for run_id, cost in results.items():
        parsed = _cell(run_id)
        if not parsed:
            continue
        prefix, task_arm, model = parsed
        task, arm = task_arm.split("|", 1)
        if prefix == a and arm in arm_map:
            cells.setdefault((task, model), {}).setdefault("a", []).append(cost["total"])
        elif prefix == b and arm in arm_map.values():
            cells.setdefault((task, model), {}).setdefault("b", []).append(cost["total"])
    for (task, model), arms in sorted(cells.items()):
        if not arms.get("a") or not arms.get("b"):
            continue
        spread = max(arms["b"]) - min(arms["b"])
        med_a, med_b = statistics.median(arms["a"]), statistics.median(arms["b"])
        rows.append({"task": task, "model": model, "n_a": len(arms["a"]), "n_b": len(arms["b"]),
                     "median_a": med_a, "median_b": med_b, "ratio": med_a / med_b if med_b else None,
                     "reference_spread": spread, "bar": med_b + spread, "pass": med_a <= med_b + spread})
    return rows


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["--agy-tokens"]:
        if len(argv) != 2:
            print("usage: cost.py --agy-tokens <run-dir>", file=sys.stderr)
            return 2
        print(json.dumps(agy_tokens(Path(argv[1])), separators=(",", ":")))  # run-arm.sh's sed expects no spaces
        return 0
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("runs", nargs="+", type=Path)
    parser.add_argument("--compare", help="PREFIX_A=PREFIX_B, e.g. u-=m-")
    parser.add_argument("--arms", default="factory-v030=factory-v021",
                        help="ARM_A=ARM_B arm names inside the run ids (default factory-v030=factory-v021)")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--recompute", action="store_true",
                        help="also print each run's per-line (old meter) total beside the deduplicated one")
    args = parser.parse_args(argv)
    results = {run.name: build_cost(run) for run in args.runs if run.is_dir()}
    if not results:
        parser.error("no run directories given")
    if args.recompute:
        for run in args.runs:
            if run.name in results:
                results[run.name]["total_per_line"] = build_cost(run, dedupe=False)["total"]
    rows = None
    if args.compare:
        a, b = args.compare.split("=", 1)
        arm_a, arm_b = args.arms.split("=", 1)
        rows = compare(results, a, b, {arm_a: arm_b})
    if args.json:
        print(json.dumps({"builds": results, "compare": rows}, indent=2))
        return 0
    print(f"{'run':34s} {'total':>8s} {'builder':>8s} {'subagent':>8s} {'executor':>8s} {'gate':>6s} {'calls':>6s}"
          + (f" {'per-line':>8s} {'ratio':>6s}" if args.recompute else ""))
    for run_id, c in sorted(results.items()):
        old = (f" {c['total_per_line']/1e6:8.2f} {c['total']/c['total_per_line'] if c['total_per_line'] else 0:6.3f}"
               if args.recompute else "")
        print(f"{run_id:34s} {c['total']/1e6:8.2f} {c['builder']/1e6:8.2f} {c['subagents']/1e6:8.2f} "
              f"{c['executors']/1e6:8.2f} {c['gate_plugin']/1e6:6.2f} {c['calls']:6d}{old}")
    if rows is not None:
        print("\ncell          n     median A   median B   ratio   B spread   bar      criterion 17")
        for r in rows:
            print(f"{r['task']} {r['model']:7s} {r['n_a']}/{r['n_b']}  {r['median_a']/1e6:9.2f}M {r['median_b']/1e6:9.2f}M "
                  f"{r['ratio']:6.2f}x {r['reference_spread']/1e6:8.2f}M {r['bar']/1e6:7.2f}M  {'PASS' if r['pass'] else 'FAIL'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
