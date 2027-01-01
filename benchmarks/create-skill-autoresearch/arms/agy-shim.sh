#!/usr/bin/env bash
# agy-shim.sh: sourced by run-arm.sh (HOST=agy) and selftest-agy-shim.sh. write_agy_shim <out> <real-agy> <calls-log>
# <usage-log> writes the `agy` a build finds first on its PATH (the real agy is not on that PATH):
#
#   - it logs one timestamp per call to <calls-log>;
#   - a print call (-p/--print/--prompt) is an executor, judge or gate run the build started: the shim runs the real
#     agy with --output-format json (text callers) or the caller's own json/stream-json, and appends one JSON line
#     per call to <usage-log> ({ts, model, format, status, exit, usage, conversation_id, duration_seconds, cwd}), the
#     record scoring/cost.py meters executors from. agy's print mode writes no usage anywhere else;
#   - what the caller sees is unchanged: a text caller gets `response` verbatim on stdout (agy's text mode prints the
#     same bytes) and nothing on a failed call (agy prints its error on stderr either way, and exits 1); json is
#     passed through whole, stream-json line by line as it arrives; the exit code is agy's;
#   - any other call (agy models, agy --version, an interactive session) execs the real agy untouched, unlogged in
#     <usage-log>.
# stdlib Python only; the interpreter is resolved when the shim is written.
write_agy_shim() {
  local out="$1" real="$2" calls="$3" usage="$4"
  local py paths
  py="$(command -v python3)" || { echo "write_agy_shim: python3 not found" >&2; return 1; }
  paths="$("$py" -c 'import json, sys; print(", ".join(json.dumps(a) for a in sys.argv[1:]))' "$real" "$calls" "$usage")"
  cat >"$out" <<SHIM
#!$py
import json, os, subprocess, sys, time

REAL, CALLS, USAGE = $paths
args = sys.argv[1:]
with open(CALLS, "a") as fh:
    fh.write(f"{int(time.time())}\n")
PRINT_FLAGS = ("-p", "--print", "-print", "--prompt", "-prompt")
if not any(a in PRINT_FLAGS or a.split("=", 1)[0] in PRINT_FLAGS for a in args):
    os.execv(REAL, [REAL] + args)

fmt, model, rest, i = "text", None, [], 0
while i < len(args):
    a = args[i]
    name = a.split("=", 1)[0]
    if name in ("--output-format", "-output-format"):
        if "=" in a:
            fmt, i = a.split("=", 1)[1], i + 1
        else:
            fmt, i = (args[i + 1] if i + 1 < len(args) else fmt), i + 2
        continue
    if name in ("--model", "-model"):
        model = a.split("=", 1)[1] if "=" in a else (args[i + 1] if i + 1 < len(args) else None)
    rest.append(a)
    i += 1

run_fmt = "json" if fmt == "text" else fmt
proc = subprocess.Popen([REAL] + rest + ["--output-format", run_fmt], stdout=subprocess.PIPE)
result, raw = None, b""
if run_fmt == "stream-json":
    for line in proc.stdout:
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("event") == "result" and isinstance(event.get("result"), dict):
            result = event["result"]
else:
    raw = proc.stdout.read()
    try:
        parsed = json.loads(raw)
        result = parsed if isinstance(parsed, dict) else None
    except ValueError:
        result = None
    if fmt == "text":
        if result is None:
            sys.stdout.buffer.write(raw)
        elif result.get("status") == "SUCCESS" or result.get("response"):
            sys.stdout.write(result.get("response") or "")
    else:
        sys.stdout.buffer.write(raw)
    sys.stdout.flush()
code = proc.wait()
record = {"ts": time.time(), "model": model, "format": fmt, "exit": code,
          "status": (result or {}).get("status"), "usage": (result or {}).get("usage"),
          "conversation_id": (result or {}).get("conversation_id"),
          "duration_seconds": (result or {}).get("duration_seconds"), "cwd": os.getcwd()}
with open(USAGE, "a") as fh:
    fh.write(json.dumps(record, separators=(",", ":")) + "\n")
sys.exit(code)
SHIM
  chmod +x "$out"
}
