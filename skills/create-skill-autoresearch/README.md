# create-skill-autoresearch

A factory that builds agent skills. You give it a purpose and examples of good output. It returns a tested skill, a
benchmark, and a verdict on whether the skill is ready to ship.

The factory does not trust its own draft. It measures the skill against your examples and improves it in a loop. It
compares the agent with the skill against the agent without it. Then an independent panel reviews the result. A skill
ships only when the measurements and the panel agree.

## How it works

```mermaid
flowchart TD
  I["1. Interview<br/>purpose, gold standards, scope"] --> R["2. Research<br/>study the materials, write the rubric"]
  R --> D["3. Draft<br/>write the skill, the evaluator, the data split"]
  D --> B["Baseline<br/>score the draft, measure noise"]
  B --> L["4. Improve<br/>one change per experiment, keep or revert"]
  L -->|held-out score stops improving| G["5.0 Gate<br/>agent with skill vs agent without"]
  B -->|draft already meets the target| G
  G --> P["5.2 Panel<br/>independent reviewers, cited evidence"]
  P -->|cited finding| F["Fix cycle<br/>fix only the finding, re-score, re-check"]
  F --> V
  P --> V["5.4 Verdict<br/>SHIP · SHIP WITH CAVEATS · UNSHIPPED"]
```

- **Gold standards.** Your examples of correct output. The factory tunes on some and keeps others held out. Every stop
  rule and the ship rule read the held-out score, so the skill cannot ship on an overfit score.
- **Gate.** The same cases run with the skill and without it. The skill must add value over the bare model.
- **Panel.** Reviewers score the skill in their own context. They never see the builder's reasoning. A reviewer must
  quote the skill to support a finding.
- **Fix cycle.** A real defect from the panel does not end the build. The builder fixes only that finding, re-scores the
  skill and re-runs the gate. The reviewer who raised the finding checks the fix.
- **Scripts decide.** `check_gate.py --next` prints the next step as one command. The verdict comes from scripts and
  receipts, not from the builder's own claim.

### Two kinds of skill

| Metric | Example | Who decides the verdict |
|---|---|---|
| Answer key (`metric: answer-key`) | a skill that builds a purchase order | the gate and the held-out score; one reviewer can veto with cited evidence |
| LLM judge (`metric: llm-judge`) | a skill that writes commit messages | a panel of three reviewers, plus the gate |

### Profiles

Small or fast builder models (Haiku, Flash, mini) use the **lite** profile. It uses one reviewer, a shorter improvement
loop, two runs per gate arm and a smaller noise estimate. Other models use the **full** profile.

## Benchmarks

The benchmark builds each skill many times with v0.3.1 and with v0.2.1, on the same model and host. A fixed grader
(Claude Haiku) scores every built skill on held-out cases. Cost is in token units on a deduplicated meter.

Final result on Claude Code, 20 builds per cell, both versions in the same permission mode:

| Task | Builder | Cost vs v0.2.1 | Quality v0.3.1 / v0.2.1 |
|---|---|---|---|
| Purchase orders | Sonnet | **0.90×** | 0.975 / 0.972 |
| Commit messages | Sonnet | **0.94×** | 0.971 / 0.971 |
| Student aid index | Haiku | **0.85×** | 0.874 / 0.859 |
| Student aid index | Sonnet | 1.14× | 0.985 / 0.985 |
| Purchase orders | Haiku | 1.36× | 0.958 / 0.969 |
| Commit messages | Haiku | 1.46× | 0.921 / 0.921 |

- Quality is equal or better than v0.2.1 in 5 of 6 cells.
- Cost is lower in 3 of 6 cells.
- Use **Sonnet** as the builder. With Haiku, v0.3.1 costs more than v0.2.1 on two tasks.
- Per-cell noise is large. Read single runs with care.

A pilot on Google Gemini (Neon, Hydrogen) through the `agy` CLI is in progress. The method, all runs, the loop history
and the caveats are in [benchmarks/create-skill-autoresearch/](../../benchmarks/create-skill-autoresearch/).

## Usage

Install the skill:

```bash
npx skills add a-tokyo/agent-skills --skill create-skill-autoresearch
```

Then ask your agent to build a skill. Give it a purpose and some examples of good output. See [SKILL.md](SKILL.md) for
the full procedure.

- **Companions.** The factory uses `skill-creator`, `writing-for-agents`, `autoresearch`, `premortem` and `handoff`
  when they are installed. Without them, it uses a built-in fallback.
- **Hooks.** The plugin install also adds guard hooks. They stop pattern kills, poll loops and unfinished builds. An
  `npx skills` install copies the hook files but does not run them.
- **Hosts.** Claude Code, Cursor, Codex and OpenCode. See [references/hosts.md](references/hosts.md).
- **Everything wired up.** The [agent-skills-harness](https://github.com/a-tokyo/agent-skills-harness) has the factory,
  its companions and its tests in one place.

## License

MIT
