#!/usr/bin/env bash
# run-and-score.sh <arm> <model> <run-id> [task] [executor-runs]
#
# One build (run-arm.sh) followed by its deterministic score; appends one row to results/scores.csv.
# executor-runs applies to task-2 and task-3 only and defaults to 2 per holdout, the published method.
# env_failure runs (exit 75) are retried once under a "-retry" run-id and never scored.
# SCORE_ONLY=1 skips the build and scores an existing run dir (e.g. one whose scoring step failed); it is the only
# way to reuse a run ID. An executor credential is required up front. Offline check: arms/selftest-run-and-score.sh.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCH="$(cd "$HERE/.." && pwd)"
ARM="$1"; MODEL="$2"; RUN_ID="$3"; TASK_NAME="${4:-task}"; EXEC_RUNS="${5:-2}"
RUNS_ROOT="${BENCH_RUNS_ROOT:-${TMPDIR:-/tmp}/create-skill-autoresearch-bench}"

# The scorer's execution dimension needs an executor credential; without one it scores execution 0, which is no
# result. Checked before any build so a row never records that.
if [ -z "${ANTHROPIC_API_KEY:-}" ] && [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ ! -s "$BENCH/.auth-token" ]; then
  echo "# $RUN_ID: no executor credential (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN or .auth-token); not scored" >&2
  exit 2
fi
# Run IDs are one-shot: an existing run dir is only ever re-scored (SCORE_ONLY=1), never built over or scored
# under a newly requested arm/model.
if [ "${SCORE_ONLY:-0}" = "1" ]; then
  [ -f "$RUNS_ROOT/$RUN_ID/meta.json" ] || { echo "# $RUN_ID: SCORE_ONLY=1 but no $RUNS_ROOT/$RUN_ID/meta.json" >&2; exit 2; }
elif [ -e "$RUNS_ROOT/$RUN_ID" ]; then
  echo "# $RUN_ID: run dir already exists ($RUNS_ROOT/$RUN_ID); pick a new run ID or re-score it with SCORE_ONLY=1" >&2
  exit 2
fi

if [ "${SCORE_ONLY:-0}" = "1" ]; then
  code="$(sed -n 's/.*"exit_code": \([0-9]*\).*/\1/p' "$RUNS_ROOT/$RUN_ID/meta.json")"
  # run-arm.sh exits 75 for an env failure and meta.json records it as env_failure: a re-score keeps
  # the exclusion (never scored) and exits 75 without starting the retry build.
  if grep -q '"env_failure": 1' "$RUNS_ROOT/$RUN_ID/meta.json"; then
    echo "# $RUN_ID: env_failure in meta.json, not scored" >&2
    exit 75
  fi
else
  "$HERE/run-arm.sh" "$ARM" "$MODEL" "$RUN_ID" "$TASK_NAME"
  code=$?
fi
if [ "$code" = "75" ]; then
  RUN_ID="$RUN_ID-retry"
  [ -e "$RUNS_ROOT/$RUN_ID" ] && { echo "# $RUN_ID: retry run dir already exists; not built or scored" >&2; exit 2; }
  "$HERE/run-arm.sh" "$ARM" "$MODEL" "$RUN_ID" "$TASK_NAME"; code=$?
  [ "$code" = "75" ] && { echo "# $RUN_ID: env_failure twice, not scored" >&2; exit 75; }
fi

case "$TASK_NAME" in
  task)   OUT="conventional-commits"; SCORER="score.mjs"; EXTRA=() ;;
  task-2) OUT="purchase-order-builder"; SCORER="score-task2.mjs"; EXTRA=(--runs "$EXEC_RUNS") ;;
  task-3) OUT="student-aid-index"; SCORER="score-task3.mjs"; EXTRA=(--runs "$EXEC_RUNS") ;;
esac
RUN="$RUNS_ROOT/$RUN_ID"
BUILD_DIR="$RUN/ws"; [ -d "$BUILD_DIR" ] || BUILD_DIR="$RUN/work"  # run dirs from before the ws/ rename
node "$BENCH/scoring/$SCORER" "$BUILD_DIR/output/$OUT" --executor-out "$RUN" ${EXTRA[@]+"${EXTRA[@]}"} > "$RUN/score.txt" 2>&1
metric() { sed -n "s/^METRIC $1=//p" "$RUN/score.txt"; }
if [ -z "$(metric overall_score)" ]; then
  echo "# $RUN_ID: scoring failed, no row written — see $RUN/score.txt" >&2
  exit 1
fi
# The executor the scorer actually used (score.mjs: api | claude-cli; task-2/3: claude-cli+api-key | +oauth).
executor="$(node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
process.stdout.write(String((r.execution && r.execution.executor) || ""))' "$RUN/score-report.json" 2>/dev/null)"
scores="$(metric compliance),$(metric craft),$(metric execution),$(metric overall_score)"
# A build that produced no SKILL.md is a scored failure, not a missing result: the credential was checked above and
# an executor fault exits the scorer without METRIC lines, so nothing ran because there was nothing to run.
if [ -z "$executor" ] && [ ! -f "$BUILD_DIR/output/$OUT/SKILL.md" ]; then
  executor="not-executed:missing-skill"; scores="0.000,0.000,0.000,0.000"
fi
if [ -z "$executor" ]; then
  echo "# $RUN_ID: no execution.executor in $RUN/score-report.json, no row written — see $RUN/score.txt" >&2
  exit 1
fi
wall="$(sed -n 's/.*"wall_seconds": \([0-9]*\).*/\1/p' "$RUN/meta.json")"
note="exit=$code"; [ "${HOST:-claude}" = "claude" ] || note="$note host=$HOST"
echo "$RUN_ID,$ARM,$MODEL,$scores,$wall,$executor,$note,$TASK_NAME" \
  >> "$BENCH/results/scores.csv"
echo "# $RUN_ID: overall=${scores##*,} executor=$executor" >&2
# The run dir is scratch; its cost and fidelity evidence goes into results/ (tracked) as soon as it exists.
python3 -B "$BENCH/scoring/cost.py" "$RUN" --json 2>/dev/null | python3 -c '
import json, sys
c = json.load(sys.stdin)["builds"]
for run_id, v in c.items():
    print(",".join([run_id] + [str(round(v[k])) for k in ("builder", "subagents", "executors", "gate_plugin", "total")]
                   + [str(v["calls"]), str(v["sessions"])]))' >> "$BENCH/results/costs.csv" \
  || echo "# $RUN_ID: cost row not written" >&2
python3 -B "$BENCH/scoring/fidelity.py" "$RUN" 2>/dev/null | python3 -c '
import json, sys
text = sys.stdin.read()
for build in json.loads(text[text.index("{"):])["builds"]:
    print(json.dumps(build, sort_keys=True))' >> "$BENCH/results/fidelity.jsonl" \
  || echo "# $RUN_ID: fidelity row not written" >&2
# The build's npm download cache (npx tools) is no evidence and grows a matrix by gigabytes: drop it once scored.
if [ -d "$RUN/home/.npm" ]; then chmod -R u+w "$RUN/home/.npm" 2>/dev/null; rm -rf "$RUN/home/.npm"; fi
