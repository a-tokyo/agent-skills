#!/usr/bin/env python3
"""selftest-cost.py — offline proof that cost.py counts each API call once. Must print SELFTEST PASS.

Claude Code writes one jsonl line per content block, each repeating the message's usage. The fixture session holds a
three-block message (one id pair on three lines), a one-block message, a line with usage but no ids (kept: nothing
says it repeats), and a two-block message in a subagent file (dedupe is per file). A second file reusing the first
message's ids counts again: ids are only compared within one session file.

The agy path (HOST=agy): a stream-json transcript whose builder conversation has two model steps (one reported DONE
twice), a tool step and an ACTIVE text delta (neither carries model usage), and one subagent step in another
conversation; one invoke_subagent step (reported ACTIVE, then DONE naming conversation "sub1", whose brain log under
the run's HOME holds one call without thinking tokens); an agy-usage.jsonl from the shim with two metered executor
calls and one failed call without usage.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("cost", HERE / "cost.py")
cost = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cost)

USAGE = {"input_tokens": 10, "cache_creation_input_tokens": 100, "cache_read_input_tokens": 1000, "output_tokens": 20}
UNITS = 10 + 1.25 * 100 + 0.1 * 1000 + 5 * 20  # 335 per call


def line(msg_id: str | None, request: str | None, block: str) -> str:
    event = {"type": "assistant", "message": {"role": "assistant", "content": [{"type": block}], "usage": USAGE}}
    if msg_id:
        event["message"]["id"] = msg_id
    if request:
        event["requestId"] = request
    return json.dumps(event) + "\n"


def main() -> int:
    failures = []

    def check(name: str, got: float, want: float) -> None:
        if abs(got - want) > 1e-6:
            failures.append(f"{name}: got {got}, want {want}")

    with tempfile.TemporaryDirectory() as tmp:
        run = Path(tmp) / "x-t2-factory-v030-haiku-1"
        builder = run / "home" / ".claude" / "projects" / "-tmp-x-ws"
        (builder / "s1" / "subagents").mkdir(parents=True)
        main_session = builder / "s1.jsonl"
        main_session.write_text(
            line("msg_a", "req_a", "thinking") + line("msg_a", "req_a", "text") + line("msg_a", "req_a", "tool_use")
            + json.dumps({"type": "user", "message": {"role": "user", "content": "ok"}}) + "\n"
            + line("msg_b", "req_b", "text") + line(None, None, "text") + "not json\n")
        (builder / "s1" / "subagents" / "agent-1.jsonl").write_text(
            line("msg_a", "req_a", "text") + line("msg_a", "req_a", "tool_use"))

        units, calls = cost.session_units(main_session)
        check("main session deduplicated units", units, 3 * UNITS)
        check("main session deduplicated calls", calls, 3)
        units, calls = cost.session_units(main_session, dedupe=False)
        check("main session per-line units (old meter)", units, 5 * UNITS)
        check("main session per-line calls", calls, 5)

        built = cost.build_cost(run)
        check("builder", built["builder"], 3 * UNITS)
        check("subagents (ids compared per file)", built["subagents"], UNITS)
        check("total", built["total"], 4 * UNITS)
        check("total per-line", cost.build_cost(run, dedupe=False)["total"], 7 * UNITS)

        out = subprocess.run([sys.executable, str(HERE / "cost.py"), str(run), "--recompute", "--json"],
                             capture_output=True, text=True, timeout=60)
        if out.returncode != 0:
            failures.append(f"--recompute --json exited {out.returncode}: {out.stderr}")
        else:
            data = json.loads(out.stdout)["builds"][run.name]
            check("--recompute total", data["total"], 4 * UNITS)
            check("--recompute total_per_line", data["total_per_line"], 7 * UNITS)
        text = subprocess.run([sys.executable, str(HERE / "cost.py"), str(run), "--recompute"],
                              capture_output=True, text=True, timeout=60).stdout
        if "per-line" not in text or "0.571" not in text:
            failures.append(f"--recompute table lacks the per-line column or the 4/7 ratio:\n{text}")

    with tempfile.TemporaryDirectory() as tmp:
        run = Path(tmp) / "x-t2-factory-v030-haiku-1"
        evaluation = cost._workspace(run) / "work" / "evaluation"
        evaluation.mkdir(parents=True)
        (evaluation / "gate.json").write_text(json.dumps({"model": "claude-haiku-5-5"}))
        (evaluation / "plugin-eval.json").write_text(json.dumps({"costUsd": 0.5}))
        (evaluation / "plugin-eval.1.prev.json").write_text(json.dumps({"costUsd": 0.25}))
        (evaluation / "plugin-eval.2.prev.json").write_text(json.dumps({"costUsd": 0.125}))
        price = cost.PRICE_PER_MTOK["haiku"] / 1e6
        check("gate sums all three runs (two archived)", cost.gate_plugin_units(run), 0.875 / price)

    agy_usage = {"input_tokens": 100, "cache_read_tokens": 1000, "output_tokens": 10, "thinking_tokens": 4}
    agy_unit = 100 + 0.1 * 1000 + 5 * (10 + 4)  # 270 per call

    def ev(kind: str, **body) -> str:
        return json.dumps({"event": kind, **body}, separators=(",", ":")) + "\n"

    def step(conv: str, index: int, state: str = "DONE", kind: str = "agent_response", usage: dict | None = None) -> str:
        update = {"conversation_id": conv, "step_index": index, "state": state, "step_type": kind}
        if usage:
            update["usage"] = usage
        return ev("step_update", step_update=update)

    with tempfile.TemporaryDirectory() as tmp:
        run = Path(tmp) / "g-t1-factory-v030-neon-1"
        run.mkdir()
        (run / "meta.json").write_text(json.dumps({"host": "agy"}))
        (run / "transcript.txt").write_text(
            ev("init", conversation_id="m", init={"model": "gemini-4-neon"})
            + step("m", 0, kind="user_input") + step("m", 1, usage=agy_usage) + step("m", 1, usage=agy_usage)
            + step("m", 2, kind="tool") + step("m", 3, state="ACTIVE") + step("s", 0, usage=agy_usage)
            + step("m", 3, usage=agy_usage) + "not json\n"
            + ev("step_update", step_update={"conversation_id": "m", "step_index": 4, "state": "ACTIVE",
                                             "step_type": "subagent", "subagent_info": {"subagents": [{"role": "r"}]}})
            + ev("step_update", step_update={"conversation_id": "m", "step_index": 4, "state": "DONE",
                                             "step_type": "subagent", "subagent_info": {"subagents": [
                                                 {"role": "Panel Verifier-A", "conversation_id": "sub1"}]}})
            + ev("result", result={"conversation_id": "m", "status": "SUCCESS", "usage": agy_usage}))
        (run / "agy-usage.jsonl").write_text(
            json.dumps({"status": "SUCCESS", "usage": agy_usage}) + "\n"
            + json.dumps({"status": "SUCCESS", "usage": agy_usage}) + "\n"
            + json.dumps({"status": None, "usage": None, "exit": 1}) + "\n")
        brain = run / "home" / ".gemini" / "antigravity-cli" / "brain" / "sub1" / ".system_generated" / "logs"
        brain.mkdir(parents=True)
        (brain / "transcript.jsonl").write_text(
            json.dumps({"step_index": 0, "type": "USER_INPUT", "content": "x"}) + "\n"
            + json.dumps({"step_index": 1, "type": "PLANNER_RESPONSE", "input_tokens": 100,
                          "cache_read_tokens": 1000, "output_tokens": 10, "thinking": "..."}) + "\n")
        brain_unit = 100 + 0.1 * 1000 + 5 * 10  # 250: the brain log records no thinking tokens
        built = cost.build_cost(run)
        check("agy builder (two steps, DONE twice counted once)", built["builder"], 2 * agy_unit)
        check("agy subagents (other stream conversation + invoked subagent's brain log)", built["subagents"],
              agy_unit + brain_unit)
        check("agy executors (shim log, failed call without usage skipped)", built["executors"], 2 * agy_unit)
        check("agy gate_plugin", built["gate_plugin"], 0)
        check("agy total", built["total"], 5 * agy_unit + brain_unit)
        check("agy calls", built["calls"], 6)
        tokens = cost.agy_tokens(run)
        check("agy input_total = input + cache_read", tokens["input_total"], 6 * 1100)
        check("agy output_tokens = output + thinking", tokens["output_tokens"], 5 * 14 + 10)
        out = subprocess.run([sys.executable, str(HERE / "cost.py"), "--agy-tokens", str(run)],
                             capture_output=True, text=True, timeout=60)
        if '"input_total":6600,' not in out.stdout:
            failures.append(f"--agy-tokens output lacks the compact input_total run-arm.sh reads: {out.stdout!r}")
        if cost._cell(run.name) != ("g-", "t1|factory-v030", "neon"):
            failures.append(f"_cell does not parse an agy run id: {cost._cell(run.name)}")
        (run / "transcript.txt").write_text(
            ev("result", result={"conversation_id": "m", "status": "SUCCESS", "usage": agy_usage}))
        (run / "agy-usage.jsonl").write_text("")
        check("agy builder falls back to the result usage without steps", cost.build_cost(run)["builder"], agy_unit)

    for failure in failures:
        print("FAIL:", failure)
    print("SELFTEST FAIL" if failures else "SELFTEST PASS")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
