# Benchmark — create-skill-autoresearch

End-to-end factory benchmark: the **same model builds the same skill from the same brief** with no
skills, with Anthropic's single-pass `skill-creator`, or with the full `create-skill-autoresearch`
pipeline. The **produced skill** is then scored by executing it against held-out answer keys, not by
reading it.

## Tasks

**task** — `conventional-commits` ([`task/brief.md`](task/brief.md)). Turn a staged diff summary
into a commit message that follows a team's conventions beyond the public spec (scope = top-level
directory, `build(deps)`, dual breaking-change markers, `- ` bullet bodies, `revert:` + SHA body).
Six gold standards; three holdouts recombine the conventions.

**task-2** — `purchase-order-builder` ([`task-2/brief.md`](task-2/brief.md)). Turn a free-text
purchase request into a purchase-order JSON by looking items, vendors, cost centers, sites and
exchange rates up in replaceable master-data CSVs. A hybrid skill: deterministic lookups belong in
bundled scripts, judgement in the prose. The rules are only partly written down, and the written
policy is deliberately stale (wrong approval thresholds, "cheapest wins"); seven gold standards show
actual practice — preferred-before-cheapest after FX and vendor contract discounts, blocked vendors,
minimum order quantities, number-word quantities, merged duplicate lines, a software-spend approval
floor, exact exception codes and details. Five holdouts use **different master data** (other SKUs,
prices, vendors, codes, a new currency), so a skill that memorises gold outputs fails. Gold
standards and the answer key come from one seeded generator and reference solver
([`task-2/tools/`](task-2/tools/)), which no arm ever sees.

**task-3** — `student-aid-index` ([`task-3/brief.md`](task-3/brief.md)). Turn a FAFSA submission
summary into the federal Student Aid Index result for the 2027–28 award year: dependency status,
formula (A, B or C), family size, maximum- and minimum-Pell indicators, the formula's main intermediate
values and the SAI. The rules are **not in the materials**. They are the published federal methodology
(Federal Student Aid's 2027–28 SAI and Pell Grant Eligibility Guide, June 2026, and the HHS poverty
guidelines it points to), which a builder has to research. `materials/format.md` fixes only the file
formats. Three gold results are summaries (no intermediates) and confirm an implementation without
teaching one. [`task-3/tools/generate.py`](task-3/tools/generate.py) checks the solver against the
guide's own worked exemplar, proves the prior edition's rules miss every gold SAI, and proves every
misread clause in `solve.NAIVE` changes a holdout score while ten of the eleven change no gold SAI.
Sources, the clause map and the memory pre-flight showing the models do not know the 2027–28 tables are
in [`task-3/NOTES.md`](task-3/NOTES.md), which no run receives. Six holdouts.

**Task-3 does not qualify under Amendment 6** (bare median ≤ 0.70 on both models), after four designs.
Bare-arm probes, 2026-10-30 (iterations 1–3: one build per model; iteration 4: three):

| Design iteration (run ids) | bare Sonnet 5.5 | bare Haiku 5.5 |
|----------------------------|-----------------|----------------|
| 1 — stale rules, full gold quotes (`t3probe-*`) | 1.000 | 0.932 |
| 2 — + holdout-only regimes documented in the format guide (`t3i2probe-*`) | 0.933 | 0.921 |
| 3 — + desk-log gold, heavy-box rule settled (`t3i3probe-*`) | 1.000 | 0.985 |
| 4 — research variant: rules only in the public 2027–28 SAI guide (`t3r-bare-*`, n=3) | 0.973 / 0.985 / 0.985 (median 0.985) | 0.188 / 1.000 / 0.974 (median 0.974) |

In iterations 1–3 (freight quotes), both models reproduced the gold quotes in 2–6 minutes and implemented
every rule the guide stated. Their only misses were one script bug and one rule that no gold quote or
guide sentence settled, and that rule was then fixed. Iteration 4 removed the rules from the materials
entirely. Every bare build still found the guide by web search (4–8 searches), downloaded the PDF,
extracted its text and implemented it in 3–12 minutes; five of six scored execution ≥ 0.986. The one low
build (`t3r-bare-haiku-1`, 0.188) researched too, but kept a "state tax allowance" table from the
pre-2024 EFC formula, which does not exist in the SAI, and its skill refuses to run without it. A
complete public standard with a worked exemplar is not a knowledge gap for a builder that can use the
web. Rows are in `results/` on this branch only.

Holdouts never reach a builder in any task.

## Arms

| Arm | What the builder gets |
|-----|----------------------|
| `bare` | brief + gold standards + materials, no skills |
| `skill-creator` | the same + Anthropic's `skill-creator` |
| `factory-v021` | the same + `create-skill-autoresearch` v0.2.1 (agent-skills commit `99652ee`) with its July companions (autoresearch, premortem, handoff) |
| `factory` | the same + the current `create-skill-autoresearch` with its declared companions ([`companions/`](companions/)) |

`tribunal` is absent from every arm, so Phase 5 runs the factory's inline panel. Factory arms run
unattended with a 6-iteration autoresearch budget.

**Haiku runs the lite profile on the `factory` arm.** From harness `53dd1b5` on, the factory has a lite profile for
small builder models (verdict-rules.json `lite`: 2 gate runs per arm, a Phase 4 budget capped at 3 experiments, a
one-reviewer panel with no synthesis round, one rescore per commit). SKILL.md tells a small model to switch it on
itself; so the measurement does not depend on that choice, `arms/run-arm.sh` puts `CSA_PROFILE=lite` in the build's
environment when the arm is `factory` and the builder alias is `haiku`, and the scripts read it ahead of
`work/manifest.yaml`. Sonnet and Opus builds, and every other arm (`factory-v021` included), get no `CSA_PROFILE`.
`meta.json` records `"profile"` (`lite` or `default`). Runs before this change (`r19-*` and earlier) ran Haiku on
the full profile.

A factory that ships `hooks/hooks.json` (v0.3.0 from cycle 3 on) loads as a plugin
(`claude -p --plugin-dir <run>/plugins/create-skill-autoresearch`), so its kill guard — a `PreToolUse`
hook that blocks `pkill`, `killall` and pgrep-fed kills — is active, and from `u-*` on so is its finish
guard, a `Stop` hook that sends an unfinished build back once; the skill is then listed as
`create-skill-autoresearch:create-skill-autoresearch`. Earlier `factory` runs and `factory-v021` place
the skill under the fake HOME's `~/.claude/skills/` instead. [`arms/smoke-kill-guard.sh`](arms/smoke-kill-guard.sh)
is a one-call check that the guard blocks a dummy `pkill` under that load. Its single run on
2026-10-18 (Haiku 5.5, Claude Code 2.1.301) passed: the agent got the guard's message as a tool error,
the session continued, and `fidelity.py` counted 0 kill commands and 1 blocked attempt.

On macOS every isolated HOME but Cursor's (both scripts) gets an empty throwaway `login.keychain-db` as
its default keychain ([`arms/throwaway-keychain.sh`](arms/throwaway-keychain.sh)): without one, a tool
storing a credential raised a "Keychain Not Found" dialog on the maintainer's screen. Every `security`
call runs under the isolated HOME; the real keychain and its search list are never touched.

`HOST=cursor arms/run-and-score.sh factory sonnet <run-id> [task-2]` runs the same build under
`cursor-agent -p --force --trust --output-format stream-json` (Sonnet 5.5 = `claude-sonnet-5-5-high`;
`CURSOR_MODEL` overrides). The skills go in the workspace's `.agents/skills/`, the kill guard runs as a
project `beforeShellExecution` hook in `.cursor/hooks.json`, and the build's PATH holds no `claude`
(checked before the run; `meta.json` records `host`, `claude_on_path` and `home_isolated`). cursor-agent
keeps its login in the macOS login Keychain, so on macOS the arm now isolates HOME as the Claude arm does,
with one symlink (`Library/Keychains`) carrying the login: the maintainer's `~/.cursor`, `~/.claude` and
`~/.agents` skills, rules, plugins and hooks are out of reach. Cursor's own bundled skills and any
team-managed plugins still load, since they come with the account. Off macOS the arm keeps the maintainer's
HOME (`home_isolated: false`). Tokens come from the transcript's final
`result` event (the top-level session; subagent usage is not broken out). `fidelity.py` reads the
stream-json transcript's shell calls, counting a hook-rejected one as blocked.

Smoke build `a3-t1-factory-cursor-sonnet-1` (task, 2026-10-19, harness `6a9f6f2`, cursor-agent
2026.10.16): exit 0 in 2549 s, overall **0.921** (compliance 1.000, craft 0.667, execution 0.952),
7.46M input / 79k output tokens, `meta.json` `claude_on_path: false`. Its gate validated in manual mode
(`uplift.json`, 6 gold cases, mean Δ +0.329, `input-05` at Δ <= 0) with `cursor-agent` as the executor,
research and panel ran as Cursor subagents, and it ended `UNSHIPPED` (training 0.813 below the 0.85
target), which `check_gate.py --finish` accepts. One build is a smoke test, not a result; its token cells
were filled from `meta.json` after a separator bug in the cursor branch left them empty. It ran before
HOME isolation, with the maintainer's HOME: `~/.claude/skills` (the builder read the synced `tribunal`
skill's `SKILL.md` there) and `~/.cursor` skills and rules were visible to it. Its prompt also named the
`cursor-agent` command to use as executor and judge; the arm's prompt now says only to use the host's
headless CLI as the factory describes, so `references/hosts.md` has to carry that.

### Gemini host (`HOST=agy`)

`HOST=agy arms/run-and-score.sh <factory|factory-v021> <neon|hydrogen> <run-id> [task]` runs the build under
Google's Antigravity CLI: `agy -p --model gemini-4-neon|gemini-4-hydrogen --dangerously-skip-permissions
--output-format stream-json`, at agy's default reasoning effort (no `--effort`; `meta.json` records `effort:
default`, `host_version` and the permission flag). macOS only.

- **Auth.** HOME is isolated. agy keeps its OAuth token in the macOS login keychain, and print mode only tries
  the keychain when `~/.gemini/antigravity-unified-session` (an empty marker file) exists; otherwise it starts an
  interactive browser login and times out after 60 s. So the run's HOME gets exactly two symlinks, never copies:
  `Library/Keychains` and `.gemini/antigravity-unified-session`. Both are required (found by trial on agy 1.6.1;
  `oauth_creds.json` and `google_accounts.json` are not used). Nothing else from `~/.gemini` is linked, so the
  maintainer's agy skills, plugins, MCP servers and settings are out of reach. Before the build, a one-word prompt
  under the isolated HOME checks the login (not metered). agy exits 0 with `"status":"ERROR"` when it cannot log
  in, so that check reads the status, and a build whose final `result` event is not `SUCCESS` is recorded as exit 1.
- **Skills.** The factory and its companions go in `$HOME/.gemini/skills/`, agy's global skills directory. The
  v0.2.1 arm gets the pinned v0.2.1 factory and companions, as on Claude. The factory ships no agy hook, so the
  kill, poll and finish guards do not run on this host in either factory arm; `fidelity.py` reports
  `kill_blocked` and `finish_guard_blocks` as 0 by construction.
- **Executors and judges.** The build's PATH holds neither `claude` nor the real `agy` (checked before the run).
  Its `agy` is [`arms/agy-shim.sh`](arms/agy-shim.sh): every nested `agy -p` the build starts (the factory's
  executors, judges and manual-gate runs, the builder's `evaluate.sh` / `run-case.sh`) runs the real agy with
  `--output-format json` and appends the call's usage to `agy-usage.jsonl`. The caller sees exactly what agy would
  have printed: `response` for a text caller, agy's JSON or stream-json for callers that asked for it, agy's stderr
  and exit code. Offline check: `bash arms/selftest-agy-shim.sh`. With no `claude`, `gate.py` picks the manual
  protocol (`$CLAUDECODE` is unset). The pinned v0.2.1 factory names no agy command, so the factory prompt names
  it for both arms: `agy -p "<prompt>" --model <id>`, plus `--dangerously-skip-permissions` for a run that uses
  tools.
- **Meter.** `scoring/cost.py` reads agy runs from three places: the builder's stream-json transcript (its DONE
  `agent_response` steps are the builder class); the shim's log (executors); and the subagents' own logs. agy
  streams only the builder's steps, so each subagent the builder starts (`invoke_subagent`; the stream names its
  conversation) is read from `brain/<id>/.system_generated/logs/transcript.jsonl` under the run's HOME. That log
  matches the stream exactly on input, cache-read and output tokens (checked on a builder conversation) but
  records no thinking tokens, so subagent thinking is not counted. Units are `input + 0.1 * cache_read + 5 * (output + thinking)`. agy reports
  cache reads apart from `input_tokens`. It does not say whether `thinking_tokens` is inside `output_tokens`, so
  thinking may be weighted twice. Comparisons stay inside one task x model cell, so only consistency across the
  two arms matters, and both arms use the same formula. `runs.csv` gets `input + cache_read` and
  `output + thinking` over all three classes. Selftest: `scoring/selftest-cost.py`.
- **Scoring stays on Claude.** The holdout grader (`scoring/score*.mjs`) runs on the maintainer's machine with
  Claude Haiku as its executor, as for every other arm and host, so a Gemini build is graded by exactly the
  grader a Claude build is. `run-and-score.sh` still needs the Claude executor credential.
- **Fidelity.** Gate, verdict, receipts, consensus, rounds and fix cycles come from the build's `work/` and
  `BENCHMARK.md`, the same as on any host. Kill commands and panel spawns come from agy's stream-json
  (`run_command` steps, and the `role` of each `invoke_subagent` subagent), not from Claude session logs.
- **Executor model.** The prompt names the command, not a model, so each builder picks its own executor and
  judge models from `agy models`. The smokes picked Gemini 3.8 Flash for executors and the gate, and Carbon or
  Argon for judges. That executor spend is part of the build's cost, and it varies with the builder's choice.

Smoke builds (task, 2026-12-19, agy 1.6.1, Gemini Neon at the default effort, factory v0.3.1 at agent-skills
`skills/` and the pinned v0.2.1). One build per arm is a smoke test, not a result.

| run | overall (compl / craft / exec) | wall | cost units (builder / subagents / executors) | gate | verdict |
|---|---|---|---|---|---|
| `smoke-agy-t1-factory-v030-neon-1` | **0.950** (1.000 / 1.000 / 0.917) | 1586 s | 4.46M (0.93 / 0.45 / 3.08), 194 calls | valid, manual, `uplift.json` 6 gold cases, mean Δ +0.231 (`input-05` Δ <= 0), executor `gemini-3.8-flash-medium` | SHIP WITH CAVEATS = consensus; 3 role receipts; `--finish` passes |
| `smoke-agy-t1-factory-v021-neon-1` | **0.921** (1.000 / 1.000 / 0.869) | 1485 s | 3.33M (0.82 / 0.32 / 2.18), 158 calls | no artifact the v0.3.1 validator reads (as for all 60 Claude `v21a-*` builds) | SHIP WITH CAVEATS |

Both builds: exit 0, `claude_on_path: false`, 0 pattern kills, 3 panel subagents, no failed nested agy call
(104 and 83). Their `results/costs.csv` rows were written before the subagent logs were metered, so they show
0 subagent units; the table has the current meter's figures.

## Scoring — deterministic, arm-independent, fixed before any run

- **task** — [`scoring/score.mjs`](scoring/score.mjs): a fixed executor (Haiku 5.5, thinking off)
  gets the produced SKILL.md as its system prompt and each holdout as the user message; the commit
  message is parsed field by field against the answer key. execution 0.60 · compliance 0.25 · craft 0.15.
- **task-2** — [`scoring/score-task2.mjs`](scoring/score-task2.mjs): a fixed **agentic** executor
  (Haiku 5.5 via `claude -p`, tools on, isolated HOME, env allowlist, 15-minute timeout) gets the
  produced skill installed and a workspace holding one holdout request plus the holdout master data,
  and must write `po.json` — checked field by field (SKUs, vendors, quantities, EUR prices and totals
  within 0.01, approval tier, review flag, exception codes and details). Two executor runs per
  holdout. execution 0.70 · compliance 0.20 (frontmatter, model-invoked, < 300 lines, scripts present
  and referenced, no gold literals hard-coded in scripts) · craft 0.10 (description what + when,
  third person, ≥ 3 script functions, a concrete example). An executor run that times out or exits
  non-zero without writing `po.json` is retried once. A second such run is an env failure for that
  case — excluded from the execution mean and reported in `score-report.json`, never scored 0 — only
  when its transcript carries an infrastructure signature (the API/network patterns `arms/run-arm.sh`
  uses, an auth error, or claude failing to spawn); without one, a timeout or a non-zero exit is the
  skill's result and scores 0. That positive-signature rule dates from the release head; before it a
  non-zero exit alone was an env failure, but no published task-2 report (151 rows, all with
  `score-report.json`) excluded a run, so it changes no number. The scorer gained the env-failure rule after the `j-*` run; there, the only executor
  runs without `po.json` (two, in one Haiku build) ended on the executor's normal final reply,
  stopping at the skill's own parser defect, so it changes no `j-*` number. The published `k-*` run
  was scored under it and had no executor faults, so the later timeout rule changes no `k-*` number.

- **task-3** — [`scoring/score-task3.mjs`](scoring/score-task3.mjs): task-2's agentic executor
  harness (imported: isolation, retry, env-failure rule), given one holdout `applicant.md`, must write
  `sai.json` — 12 checks (valid JSON plus the eleven schema fields, exact integers and nulls: the
  methodology rounds every step to whole dollars).
  execution 0.80 · compliance 0.15 · craft 0.05, fixed before any task-3 run: compliance and craft are
  near-saturated for every arm, so execution carries the separation. One executor run costs about what
  a task-2 run does (Haiku 5.5, $0.003 and 6 turns on h2 with the reference skill). Six holdouts make
  12 executor runs per score at the default `--runs 2`.

No LLM judge anywhere. `node scoring/selftest.mjs`, `node scoring/selftest-task2.mjs` and
`node scoring/selftest-task3.mjs` must print `SELFTEST PASS` before any score is trusted. The task-3
selftest also scores offline baselines (overall): the reference solver 1.000, the same solver on the
prior (2026–27) edition's tables and rules 0.700, and a naive reader with the current tables but every
clause in `solve.NAIVE` misread 0.678. A live run of `node scoring/score-task3.mjs
scoring/fixtures/t3-good-skill --runs 1` scored 1.000 on 2026-10-30. A live run of `node scoring/score-task2.mjs
scoring/fixtures/t2-good-skill` (the task-2 reference solver wrapped as a skill) scored 1.000, and of
`scoring/fixtures/t2-bad-skill` (a generic skill) 0.22, on 2026-10-15.

**Why this scorer, and what the factory uses where:** [EVALUATORS.md](EVALUATORS.md) compares it with
`claude plugin eval` (regex and LLM graders) and skill-creator's eval on six task-2 skills. It was the
most stable and cheapest, but measures absolute quality only; plugin eval with deterministic graders is
the factory's 5.0 uplift gate, and skill-creator's lenient grader is read as a ranking.

## Results — v0.3.1 (`ar09-*` + `ar10-*` against `v21a-*`, 2026)

This is the published result. The factory under test is harness `d2444a9` (the autoresearch loop's final
kept commit), byte-identical to [`skills/create-skill-autoresearch/`](../../skills/create-skill-autoresearch/)
apart from the 0.3.1 version bump. It is v0.3.0 plus four kept experiments: eval cases list every tool the
skill uses and prompt-only cases say the input is complete; metric-first builds use the one-reviewer panel
under every profile; the lite profile estimates noise from one extra baseline run instead of two; the rubric
parser reads YAML flow-mapping dimensions.

### Method

- **Host and auth.** Claude Code 2.1.348 on subscription (OAuth) auth with `--permission-mode auto` for the
  builder and every nested `claude` call. An org policy on subscription auth refuses
  `--dangerously-skip-permissions`, so `arms/run-arm.sh` and the build's shim switch to auto mode when no
  `ANTHROPIC_API_KEY` is set.
- **References.** v0.2.1 (agent-skills `99652ee`) re-measured under the same host, auth and auto mode
  (`v21a-*`, n=10 per cell). Earlier v0.2.1 references were measured in bypass mode and are not comparable.
- **Factory.** Two identical runs of the same code (`ar09-*`, `ar10-*`, n=10 each), pooled to n=20 per cell.
- **Cost** is the deduplicated meter ([`scoring/cost.py`](scoring/cost.py) counts each
  `(message.id, requestId)` once and every plugin-eval gate run), in M units of one fresh input token.
  **Quality** is the answer-key `overall` from the deterministic scorers. Both are cell medians.
- **Bar (criterion 18).** A cell passes when v0.3.1's median cost is below v0.2.1's and its median quality
  is at least v0.2.1's. G, the loop's metric, is the worst cell's max(cost ratio, v0.2.1 quality / v0.3.1
  quality); lower is better and below 1.0 means every cell passes.

### Final table

| Cell | v0.2.1 cost / quality | v0.3.1 cost / quality | Cost ratio | Criterion 18 |
|------|-----------------------|-----------------------|------------|--------------|
| commit messages, Sonnet 5.5 | 1.04 / 0.971 | 0.98 / 0.971 | 0.94× | PASS |
| purchase orders, Sonnet 5.5 | 2.01 / 0.972 | 1.82 / 0.975 | 0.90× | PASS |
| student aid, Haiku 5.5 | 2.86 / 0.859 | 2.43 / 0.874 | 0.85× | PASS |
| student aid, Sonnet 5.5 | 1.55 / 0.985 | 1.76 / 0.985 | 1.14× | fail (cost) |
| purchase orders, Haiku 5.5 | 1.59 / 0.969 | 2.16 / 0.958 | 1.36× | fail (cost, quality) |
| commit messages, Haiku 5.5 | 1.42 / 0.921 | 2.06 / 0.921 | 1.46× | fail (cost) |

**3 of 6 cells pass; quality is at or above v0.2.1 in 5 of 6.** Pooled G is 1.46. The two runs of the same code
gave G 1.89 (`ar09`) and 1.44 (`ar10`) on their own.

**Use Sonnet as the builder.** On Sonnet, v0.3.1 is cheaper than v0.2.1 on commit messages and purchase orders
at equal or better quality, and 1.14× on student aid at equal quality. On Haiku it costs 1.36–1.46× v0.2.1 on
commit messages and purchase orders; it is cheaper only on student aid.

### Autoresearch loop history

Each experiment was one change measured on the full 6-cell matrix (n=10 per cell) and kept only if it beat the
best G by more than 0.02 (the noise threshold from experiment 4), except where noted.

| # | Change | G | Status |
|---|--------|---|--------|
| 0 | r21 factory (baseline, bypass mode) | 2.01 | baseline |
| 1 | eval cases list every tool; prompt-only cases say input is complete | 1.87 | keep |
| 2 | judge returns scores-only JSON | 2.09 | discard |
| 3 | discarded experiments skip the held-out run | 1.89 | discard |
| 4 | experiment 1 re-measured unchanged | 1.88 | noise check |
| 5 | metric-first builds use one reviewer (auto mode from here) | 1.80 | keep |
| 6 | experiment 1 re-measured in auto mode (control) | 1.81 | control |
| 5r | experiment 5 re-scored against `v21a` references | 2.04 | new baseline |
| 7 | experiment 3 re-applied on 5 | 2.07 | discard |
| 8 | lite profile: noise from one extra baseline run | 1.60 | keep |
| 9 | rubric parser reads YAML flow mappings | 1.89 | keep (bug fix; 3/6 pass vs 1/6) |
| 10 | experiment 9 replicated unchanged | 1.44 | replicate; pooled with 9 |

Experiment 9 made G worse only through commit-message Haiku (1.37× to 1.89×), a cell that ranged 1.24×–2.07×
across runs of comparable code; it fixed a real parser bug and raised the pass count, so it was kept.

### Caveats

- **Per-cell noise is large.** Commit-message Haiku's cost ratio ranged 1.24×–2.07× across runs, and identical
  code gave G 1.89 and 1.44. Single-run G differences under about 0.2 are not evidence; that is why the final
  result pools two runs.
- **Bypass-mode references flattered v0.3.** Until v0.2.1 was re-measured in auto mode, experiments were scored
  against bypass-mode references, which made v0.3 look better than it was (experiment 5: 1.80 against them,
  2.04 against `v21a`). Loop rows 0–6 are on the old references and are not comparable with rows 5r–10.
- **Auto mode is not bypass mode.** The benchmark moved to auto mode because a subscription org policy blocked
  bypass; auto mode's permission checks may change what builds cost, and the earlier n=10 results ran in bypass.
- **The laptop slept during some runs.** Slept builds were detected and re-run, and none is scored, but wall
  time is not reliable and is not reported.
- **The loop optimised on the matrix it reports.** There is no held-out matrix; the replicate run (`ar10`) is
  the only check against selecting on noise.

Per-build rows for every run are in [`results/`](results/) (`runs.csv`, `scores.csv`, `costs.csv`,
`fidelity.jsonl`). The transcripts are not published: they record the maintainer's machine paths and
environment.

### Standing disclosures

- **`tests/` ships inside the skill folder.** An `npx skills` or plugin install receives the offline tests;
  Claude Code reads only the files SKILL.md references, so they cost install size, not context.
- **Guard coverage per host.** Only Claude Code has the full guard set verified live (kill, loop, subagent and
  finish guards; this benchmark ran there). Cursor: kill guard verified live as a plugin, subagent guard
  offline-tested, finish guard offline only (`cursor-agent -p` runs no `stop` hook). Codex: kill, loop and
  finish guards contract-tested offline, untested in Codex; no subagent guard. OpenCode: kill, loop and finish
  plugins tested with node, untested in OpenCode; no subagent guard. Every guard acts only inside a factory
  build ([hosts.md](../../skills/create-skill-autoresearch/references/hosts.md)).
- **Metering history.** Executor calls a builder made with `claude -p --no-session-persistence` were invisible
  to `cost.py` until the build's `claude` shim went in before `fm-*`/`vm-*`. Executors called straight against
  an API with curl or an SDK are still not counted, in either arm.
- **Run store.** Run directories before 2026-10-24 were lost with `~/.cache/csa-bench`; their published numbers
  can no longer be re-derived from transcripts.

Reproduce from the workspace's benchmarks directory (the matrix driver lives there, not in this repo) with
`caffeinate -dimsu ./drive-matrix.sh <cells-file> [concurrency]`; a single build is
`arms/run-and-score.sh factory <model> <run-id> [task-2|task-3]` (see Reproduce).

## Earlier runs (superseded by v0.3.1)

Each of these measured an earlier factory revision; their rows stay in `results/`. The run directories
of every run before 2026-10-24 were lost with `~/.cache/csa-bench` (see Standing disclosures), and cost figures
from before `fm-*`/`vm-*` predate complete metering.

- **`n10-*` (v0.3.0, harness `f3bf3b1`, n=10, October 2026, bypass mode, old meter).** Two tasks. Criterion 17
  (Amendment 4a's spread bar) passed in all four cells, but v0.3.0 was not cheaper than v0.2.1 in any: 1.03×
  on commit-message Sonnet, 1.36× and 1.64× on purchase orders, 2.92× on commit-message Haiku. Criterion 4
  passed; Haiku quality was below v0.2.1 inside the spread. 38 of 39 gates valid, 0 pattern kills executed
  (1 blocked), 19 of 39 builds `UNSHIPPED`. Its cost figures predate the deduplicated meter (Amendment 6b).

- **Cost runs (Amendment 4, `x-*` to `fp-*`, 2026-10-20 to 10-28).** On `u-*` against `m-*`, criterion 17
  failed on both Haiku cells (8.57M against a 4.99M bar, 22.64M against 9.17M) under the old metering.
  `x-*`/`y-*` compared a full against a scoped post-panel re-check (full kept, Amendment 4b), `z-*`
  measured phase workers (reverted, 4c), `fm-*`/`vm-*` were the first completely metered v0.3.0 / v0.2.1
  pair, and `fn-*` and `fp-*` metered later v0.3.0 revisions before this run.
- **`u-*` (harness `f684797`, n=5).** The previous published result. Criterion 4 passed in all cells
  (medians: purchase orders Sonnet 1.000, Haiku 0.917; commit messages Sonnet 0.946, Haiku 0.871); 20 of 20
  gates valid, 20 of 20 verdicts (13 SHIP WITH CAVEATS, 7 `UNSHIPPED`), no kill command. Two Cursor builds
  (no `claude` on PATH) both scored 0.971 with valid gates, showing the pipeline runs without Claude Code.
- **`s-*` (harness `82ec859`, n=5).** Criterion 4 passed in all cells; 19 of 20 gates valid (purchase-order
  Haiku 4 ran no gate and wrote `UNSHIPPED`), which the finish guard was then added to catch.
- **`r-*` (harness `8e505b0`, n=5) and the interim `q-*`.** 20 of 20 gates valid; eight verdicts covered
  a skill the panel had scored before a last fix, which panel binding (`f4c31cc`) then closed.
- **`p-*` (cycle 3, harness `0c94f94`, n=5).** 19 of 20 gates valid; three Haiku builds ended after the
  premortem without a verdict, which made Phase 5 run to a verdict in one turn.
- **`k-*` (cycle 2, harness `a3fa032`, n=5).** The first run with the bundled gate scripts: 19 of 20 gates
  valid against 0 of 20 for the prose-era `i-*` and `j-*` builds on the same validator, and pattern kills
  fell from one build to none.
- **`m-*-factory-v030`, `f-*`, `g-*`, `h-*`, `i-*`, `j-*`.** Development candidates. `m-*` regressed
  purchase-order Haiku by trusting the stale written policy, which `f-*`'s "gold standards win conflicts"
  rule fixed; `g-*` was killed from outside and never scored; `j-*` replaced the gate prose with scripts.

### Protocol notes (disclosed)

- **Executor change.** July used Haiku 4.5 at temperature 0; Haiku 5.5 rejects temperature and, with
  thinking on, spent the 512-token budget thinking and returned nothing. Thinking is off, and an empty
  truncated reply now throws instead of scoring 0. July and October numbers are not comparable.
- **Environment failures before `n10-*`.** A Claude Code self-update (2.1.300 → 2.1.301) killed every
  live session once, and other builds' machine-wide `pkill -f` cleanup killed more (`m-*`, `f-*`, `g-*`).
  Every session now runs with `DISABLE_AUTOUPDATER=1`, and killed attempts carry `env_failure=1` in
  `runs.csv`, retried under `-retry` or the original id.
- Factory arms run unattended; builds sometimes skip steps and say so in their own reports.

## Results — July 2026 (v0.1/v0.2, task only)

Builders `claude-sonnet-5` and `claude-haiku-4-5`, n=2 (n=1 factory-Haiku), executor Haiku 4.5 at
temperature 0. Overall medians: bare 0.896 / 0.928, skill-creator 0.896 / 0.846, factory 0.896 / 0.896
(Sonnet / Haiku). No overall uplift; the task sat at the models' floor. Rows are kept in `scores.csv`.

## Reproduce

The factory's bundled scripts (`gate.py`, `check_gate.py`, `run_owned.py`) and their offline tests run
on macOS, Linux and WSL; the harness `checks` workflow runs them on `ubuntu-latest` and `macos-latest`.
At harness `19a76d6` (v0.3.1), `npm test` passes 111 of 111 structural checks and 359 script tests (GATE PASS).

```bash
cd benchmarks/create-skill-autoresearch
node scoring/selftest.mjs && node scoring/selftest-task2.mjs   # offline: prove the probes discriminate
python3 scoring/selftest-fidelity.py                           # offline: prove the fidelity probes discriminate
python3 scoring/selftest-cost.py                               # offline: prove the cost meter counts each call once
bash arms/selftest-agy-shim.sh                                 # offline: the agy shim meters without changing output
export ANTHROPIC_API_KEY=...                                   # or CLAUDE_CODE_OAUTH_TOKEN (claude setup-token)

# one build + its score; task = conventional-commits, task-2 = purchase-order-builder
# (task-2 scores two executor runs per holdout by default, as published; a 5th argument overrides it)
arms/run-and-score.sh bare sonnet bare-t2-1 task-2
arms/run-and-score.sh skill-creator haiku sc-t2-1 task-2
arms/run-and-score.sh factory sonnet factory-t2-1 task-2

# the pinned v0.2.1 arm: check out agent-skills at 99652ee for the skill, and use companions/
# autoresearch, premortem and handoff only
FACTORY_DIR=/path/to/v0.2.1/create-skill-autoresearch COMPANIONS_DIR=/path/to/v0.2.1-companions \
  arms/run-and-score.sh factory-v021 haiku v021-t2-1 task-2

# the Gemini host (macOS, agy logged in; the score still needs the Claude credential above)
HOST=agy arms/run-and-score.sh factory neon g-t1-factory-v030-neon-1 task

# regenerate task-2 data and its answer key (deterministic)
python3 task-2/tools/generate.py
```

Each run executes in an **isolated HOME** under `$BENCH_RUNS_ROOT` (default:
`$TMPDIR/create-skill-autoresearch-bench`) — fake `$HOME`, own git config, XDG dirs, a scrubbed
`env -i` allowlist and `DISABLE_AUTOUPDATER=1` — so an unattended builder can never touch the
maintainer's real config or credentials. Builders run with `--dangerously-skip-permissions` on an API
key and with `--permission-mode auto` on subscription auth (`CLAUDE_CODE_OAUTH_TOKEN`), where an org
policy can refuse bypass mode. That is containment, not an OS sandbox: builders run on the host
filesystem, so a builder could read
outside its run directory. Holdouts and answer keys are never copied into the run directory, and every
builder transcript, session log and build directory of the October runs, `k-*` to `u-*` and `n10-*` included, was searched for holdout paths
(`task-2/holdout`, `task/holdout`, `answer-key.json`, `request-h*.md`): none found. (One `p-*` build, task Haiku 5,
named its own gold-derived key `work/evaluation/answer-key.json`; its contents differ from both holdout keys.)
`SCORE_ONLY=1` re-scores an existing run.

Prereqs: Node 18+, Python 3, the `claude` CLI, and a headless credential as above.
