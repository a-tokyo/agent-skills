#!/usr/bin/env bash
# selftest-agy-shim.sh: offline check of the build's `agy` shim (agy-shim.sh) against a stub agy that answers the way
# agy 1.6.1 does (json: one object; stream-json: step events then a result event; a bad model: error JSON, exit 1).
# Prints AGY SHIM SELFTEST PASS or exits 1.
#
#   bash arms/selftest-agy-shim.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=agy-shim.sh
. "$HERE/agy-shim.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat >"$TMP/real" <<'STUB'
#!/bin/sh
# argv goes to stderr so the checks can see what the shim passed on
printf 'argv:%s\n' "$*" >&2
fmt=text model=
while [ $# -gt 0 ]; do
  case "$1" in
    --output-format) fmt="$2"; shift ;;
    --model) model="$2"; shift ;;
    models) echo "gemini-4-neon-high"; exit 0 ;;
  esac
  shift
done
usage='{"input_tokens":100,"output_tokens":10,"thinking_tokens":4,"cache_read_tokens":1000,"total_tokens":110}'
if [ "$model" = bad ]; then
  echo 'error: invalid model selection' >&2
  printf '{"conversation_id":"","status":"ERROR","response":"","error":"invalid model","usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0}}\n'
  exit 1
fi
case "$fmt" in
  json) printf '{"conversation_id":"c1","status":"SUCCESS","response":"PONG\\n","num_turns":1,"usage":%s}\n' "$usage" ;;
  stream-json)
    printf '{"event":"init","conversation_id":"c2"}\n'
    printf '{"event":"step_update","step_update":{"conversation_id":"c2","state":"DONE","step_type":"agent_response","usage":%s}}\n' "$usage"
    printf '{"event":"result","result":{"conversation_id":"c2","status":"SUCCESS","response":"PONG\\n","usage":%s}}\n' "$usage" ;;
  text) echo "STUB TEXT MODE: the shim should never call this" ;;
esac
STUB
chmod +x "$TMP/real"
write_agy_shim "$TMP/agy" "$TMP/real" "$TMP/calls.log" "$TMP/usage.jsonl"

FAILED=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; FAILED=1; }
expect() {  # expect <name> <want> <got>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1"; printf '  want: %q\n  got:  %q\n' "$2" "$3"; fi
}
last_usage() { tail -1 "$TMP/usage.jsonl" | python3 -c "import json,sys; r=json.load(sys.stdin); print($1)"; }

got="$("$TMP/agy" -p "say PONG" --model gemini-4-neon 2>"$TMP/err")"
expect "a text call prints only the response" "PONG" "$got"
grep -q -- "--output-format json" "$TMP/err" && ok "a text call runs agy with --output-format json" || bad "text call format"
expect "a text call's usage is logged" "100 1000 10 4 text gemini-4-neon SUCCESS 0" \
  "$(last_usage 'r["usage"]["input_tokens"], r["usage"]["cache_read_tokens"], r["usage"]["output_tokens"], r["usage"]["thinking_tokens"], r["format"], r["model"], r["status"], r["exit"]')"

got="$("$TMP/agy" --print --output-format json --model=gemini-4-hydrogen "x" 2>/dev/null)"
expect "a json caller gets agy's JSON unchanged" "SUCCESS" "$(printf '%s' "$got" | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])')"
expect "--model=VALUE is read" "gemini-4-hydrogen json" "$(last_usage 'r["model"], r["format"]')"

got="$("$TMP/agy" -p x --output-format=stream-json --model gemini-4-neon 2>/dev/null)"
expect "a stream-json caller gets every line" "3" "$(printf '%s\n' "$got" | wc -l | tr -d ' ')"
expect "stream-json usage comes from the result event" "c2 100" "$(last_usage 'r["conversation_id"], r["usage"]["input_tokens"]')"

set +e
got="$("$TMP/agy" -p x --model bad 2>"$TMP/err")"; code=$?
set -e
expect "a failed text call prints nothing on stdout" "" "$got"
expect "a failed call keeps agy's exit code" "1" "$code"
grep -q "invalid model selection" "$TMP/err" && ok "agy's stderr reaches the caller" || bad "stderr passthrough"
expect "a failed call is logged with its status" "ERROR 1" "$(last_usage 'r["status"], r["exit"]')"

lines_before="$(wc -l <"$TMP/usage.jsonl" | tr -d ' ')"
expect "a non-print call execs agy untouched" "gemini-4-neon-high" "$("$TMP/agy" models 2>/dev/null)"
expect "a non-print call adds no usage line" "$lines_before" "$(wc -l <"$TMP/usage.jsonl" | tr -d ' ')"
expect "every call is logged in the calls log" "5" "$(wc -l <"$TMP/calls.log" | tr -d ' ')"

[ "$FAILED" = 0 ] && echo "AGY SHIM SELFTEST PASS" || { echo "AGY SHIM SELFTEST FAIL"; exit 1; }
