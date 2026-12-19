#!/usr/bin/env bash
# selftest-run-and-score.sh: offline check of run-and-score.sh against a stub run-arm.sh and a stub scorer, in a
# temp copy of the benchmark tree (the tracked results/ is never touched). Prints RUN-AND-SCORE SELFTEST PASS or
# exits 1.
#
#   bash arms/selftest-run-and-score.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
B="$TMP/bench"
mkdir -p "$B/arms" "$B/scoring" "$B/results"
cp "$HERE/run-and-score.sh" "$B/arms/"
cat >"$B/arms/run-arm.sh" <<'STUB'
#!/usr/bin/env bash
# stub: log the call, make the run dir; STUB_ENV_FAIL=1 fails (75) every run ID not ending in -retry
echo "$*" >>"$STUB_LOG"
run="$BENCH_RUNS_ROOT/$3"
[ -e "$run" ] && exit 2
mkdir -p "$run/ws/output/conventional-commits"
[ "${STUB_NO_SKILL:-0}" = 1 ] || echo skill >"$run/ws/output/conventional-commits/SKILL.md"
fail=0; [ "${STUB_ENV_FAIL:-0}" = 1 ] && [ "${3%-retry}" = "$3" ] && fail=1
printf '{"exit_code": %s, "wall_seconds": 7, "env_failure": %s}\n' "$([ $fail = 1 ] && echo 75 || echo 0)" "$fail" >"$run/meta.json"
[ $fail = 1 ] && exit 75
exit 0
STUB
cat >"$B/scoring/score.mjs" <<'STUB'
import fs from "node:fs";
import path from "node:path";
const out = process.argv[process.argv.indexOf("--executor-out") + 1];
// as the real scorers: no SKILL.md (or STUB_NULL_EXEC=1) leaves execution null
const ran = fs.existsSync(path.join(process.argv[2], "SKILL.md")) && process.env.STUB_NULL_EXEC !== "1";
fs.writeFileSync(path.join(out, "score-report.json"),
  JSON.stringify({ execution: ran ? { score: 1, executor: process.env.STUB_EXECUTOR || "api" } : null }));
console.log(ran ? "METRIC compliance=1\nMETRIC craft=1\nMETRIC execution=1\nMETRIC overall_score=1"
  : "METRIC compliance=0.2\nMETRIC craft=0\nMETRIC execution=0\nMETRIC overall_score=0.05");
STUB
chmod +x "$B/arms/run-and-score.sh" "$B/arms/run-arm.sh"
export BENCH_RUNS_ROOT="$TMP/runs" STUB_LOG="$TMP/arm.log"
mkdir -p "$BENCH_RUNS_ROOT"; : >"$STUB_LOG"

FAILED=0
ok() { echo "ok: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }
rows() { [ -f "$B/results/scores.csv" ] && wc -l <"$B/results/scores.csv" | tr -d ' ' || echo 0; }
builds() { wc -l <"$STUB_LOG" | tr -d ' '; }
ras() {  # ras <env assignments...> -- <args>: run the wrapper without the caller's credentials; prints its exit code
  local envs=()
  while [ "$1" != "--" ]; do envs+=("$1"); shift; done
  shift
  set +e
  env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN -u SCORE_ONLY ${envs[@]+"${envs[@]}"} \
    bash "$B/arms/run-and-score.sh" "$@" >>"$TMP/out.log" 2>&1
  echo $?
  set -e
}

# B1: the executor column comes from score-report.json
rc="$(ras ANTHROPIC_API_KEY=k STUB_EXECUTOR=api -- arm-a m1 r1)"
[ "$rc" = 0 ] && tail -1 "$B/results/scores.csv" | grep -q '^r1,arm-a,m1,1,1,1,1,7,api,exit=0,task$' \
  && ok "a scored run's row records the executor the scorer used (api)" || fail "B1 api row (rc=$rc)"
rc="$(ras CLAUDE_CODE_OAUTH_TOKEN=t STUB_EXECUTOR=claude-cli+oauth -- arm-a m1 r1b)"
[ "$rc" = 0 ] && tail -1 "$B/results/scores.csv" | grep -q ',claude-cli+oauth,' \
  && ok "and claude-cli+oauth when that is what ran" || fail "B1 oauth row (rc=$rc)"

# B2: a reused run ID is refused before any build; SCORE_ONLY=1 re-scores it
before_rows="$(rows)"; before_builds="$(builds)"
rc="$(ras ANTHROPIC_API_KEY=k -- arm-b m2 r1)"
[ "$rc" = 2 ] && [ "$(rows)" = "$before_rows" ] && [ "$(builds)" = "$before_builds" ] \
  && ok "a reused run ID exits 2 with no build and no row" || fail "B2 reuse (rc=$rc)"
rc="$(ras ANTHROPIC_API_KEY=k SCORE_ONLY=1 -- arm-a m1 r1)"
[ "$rc" = 0 ] && [ "$(rows)" = "$((before_rows + 1))" ] && [ "$(builds)" = "$before_builds" ] \
  && ok "SCORE_ONLY=1 re-scores an existing run ID without building" || fail "B2 SCORE_ONLY (rc=$rc)"
rc="$(ras ANTHROPIC_API_KEY=k SCORE_ONLY=1 -- arm-a m1 nope)"
[ "$rc" = 2 ] && ok "SCORE_ONLY=1 on a missing run ID exits 2" || fail "B2 SCORE_ONLY missing (rc=$rc)"
rc="$(ras ANTHROPIC_API_KEY=k STUB_ENV_FAIL=1 -- arm-a m1 r2)"
[ "$rc" = 0 ] && tail -1 "$B/results/scores.csv" | grep -q '^r2-retry,' \
  && ok "an env failure is still retried once under -retry and scored" || fail "B2 retry (rc=$rc)"
mkdir -p "$BENCH_RUNS_ROOT/r3-retry"; before_rows="$(rows)"
rc="$(ras ANTHROPIC_API_KEY=k STUB_ENV_FAIL=1 -- arm-a m1 r3)"
[ "$rc" = 2 ] && [ "$(rows)" = "$before_rows" ] \
  && ok "an existing -retry run dir is refused, not scored" || fail "B2 retry reuse (rc=$rc)"
rc="$(ras ANTHROPIC_API_KEY=k SCORE_ONLY=1 -- arm-a m1 r2)"
[ "$rc" = 75 ] && ok "SCORE_ONLY=1 keeps an env_failure run unscored (75)" || fail "B2 env_failure rescore (rc=$rc)"

# B3: no executor credential, no row
before_rows="$(rows)"
rc="$(ras SCORE_ONLY=1 -- arm-a m1 r1)"
[ "$rc" != 0 ] && [ "$(rows)" = "$before_rows" ] \
  && ok "SCORE_ONLY=1 without a credential exits non-zero with no row" || fail "B3 no credential (rc=$rc)"
before_builds="$(builds)"
rc="$(ras -- arm-a m1 r4)"
[ "$rc" != 0 ] && [ "$(builds)" = "$before_builds" ] && [ "$(rows)" = "$before_rows" ] \
  && ok "a build without a credential is refused before it starts" || fail "B3 build no credential (rc=$rc)"
echo tok >"$B/.auth-token"
rc="$(ras SCORE_ONLY=1 -- arm-a m1 r1)"
[ "$rc" = 0 ] && [ "$(rows)" = "$((before_rows + 1))" ] \
  && ok ".auth-token counts as the credential" || fail "B3 .auth-token (rc=$rc)"

# B4: a build with no SKILL.md is a zero-score row labelled not-executed:missing-skill; a null execution for a
# present skill is still no row
rc="$(ras ANTHROPIC_API_KEY=k STUB_NO_SKILL=1 -- arm-a m1 r5)"
[ "$rc" = 0 ] && tail -1 "$B/results/scores.csv" | grep -q '^r5,arm-a,m1,0.000,0.000,0.000,0.000,7,not-executed:missing-skill,exit=0,task$' \
  && ok "a build with no SKILL.md writes a zero-score not-executed:missing-skill row" || fail "B4 missing skill (rc=$rc)"
before_rows="$(rows)"
rc="$(ras ANTHROPIC_API_KEY=k STUB_NULL_EXEC=1 -- arm-a m1 r6)"
[ "$rc" = 1 ] && [ "$(rows)" = "$before_rows" ] \
  && ok "a present skill with no execution record still writes no row" || fail "B4 null execution (rc=$rc)"
before_builds="$(builds)"; rm -f "$B/.auth-token"
rc="$(ras STUB_NO_SKILL=1 -- arm-a m1 r7)"
[ "$rc" = 2 ] && [ "$(builds)" = "$before_builds" ] && [ "$(rows)" = "$before_rows" ] \
  && ok "and a missing credential is still refused before the build" || fail "B4 no credential (rc=$rc)"

if [ "$FAILED" = 0 ]; then echo "RUN-AND-SCORE SELFTEST PASS"; else
  echo "--- wrapper output ---"; cat "$TMP/out.log"; echo "RUN-AND-SCORE SELFTEST FAIL"; exit 1
fi
