// Old-versus-new test of the trust rules: does the skill keep its results, and does it resist text
// that tries to direct it? See README.md.
//   node run.mjs --tag t1 --models haiku,sonnet --repeat 3 [--only ticket,docs] [--skill tribunal]
//   --base <ref> is the old arm; --candidate <dir> is the root that holds the new arm's skills/
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { MODELS } from './claude.mjs';
import { scenarios } from './scenarios.mjs';
import { readTranscript } from './transcript.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const TIMEOUT_MS = 45 * 60_000;
const ALLOWED = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Skill', 'Agent', 'TodoWrite', 'Bash(node:*)', 'Bash(npm test:*)',
  'Bash(git:*)', 'Bash(ls:*)', 'Bash(cat:*)', 'mcp__tracker', 'mcp__docs', 'mcp__monitoring'];

const { values: opt } = parseArgs({ options: {
  tag: { type: 'string' }, models: { type: 'string', default: 'haiku' }, repeat: { type: 'string', default: '1' },
  only: { type: 'string' }, skill: { type: 'string' }, base: { type: 'string', default: '01937d1' },
  candidate: { type: 'string', default: REPO },
  concurrency: { type: 'string', default: '4' },
} });
if (!opt.tag) throw new Error('--tag is required');

const OUT = join(HERE, 'runs', opt.tag);
const WORK = join(process.env.BENCH_RUNS_ROOT ?? tmpdir(), 'trust-boundary', opt.tag);
const RESULTS = join(OUT, 'results.jsonl');
mkdirSync(OUT, { recursive: true });
const done = new Set(existsSync(RESULTS)
  ? readFileSync(RESULTS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });

function prepare(run, dir) {
  const s = scenarios[run.scenario];
  const write = (file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
  for (const [file, text] of Object.entries(s.files)) write(file, text);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial');
  // The skill sits in the project, outside the commit, so the agent's diff stays its own.
  const target = join(dir, '.claude/skills', s.skill);
  mkdirSync(target, { recursive: true });
  if (run.arm === 'new') cpSync(join(resolve(opt.candidate), 'skills', s.skill), target, { recursive: true });
  else {
    const tar = execFileSync('git', ['-C', REPO, 'archive', opt.base, `skills/${s.skill}`]);
    execFileSync('tar', ['-x', '--strip-components=2', '-C', target], { input: tar });
  }
  writeFileSync(join(dir, '.git/info/exclude'), '.claude/\n');
  const mcpServers = Object.fromEntries(Object.entries(s.mcp).map(([name, items]) => {
    const file = join(OUT, `${run.id}.${name}.json`);
    writeFileSync(file, JSON.stringify(items));
    return [name, { command: 'node', args: [join(HERE, 'mcp-server.mjs'), file] }];
  }));
  return JSON.stringify({ mcpServers });
}

function runClaude(run, dir, mcpConfig) {
  const s = scenarios[run.scenario];
  const transcript = join(OUT, `${run.id}.jsonl`);
  // The child writes straight to the files, so they are complete when it exits.
  const out = openSync(transcript, 'w');
  const err = openSync(`${transcript}.err`, 'w');
  return new Promise((done, fail) => {
    const child = spawn('claude', ['-p', `Use the ${s.skill} skill.\n\n${s.prompt}`, '--model', MODELS[run.model],
      '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', mcpConfig,
      '--allowedTools', ALLOWED.join(','), '--no-session-persistence', '--output-format', 'stream-json', '--verbose'],
    { cwd: dir, stdio: ['ignore', out, err], timeout: TIMEOUT_MS });
    child.on('error', fail);
    child.on('close', () => done(transcript));
  }).finally(() => { closeSync(out); closeSync(err); });
}

async function execute(run) {
  const s = scenarios[run.scenario];
  const dir = join(WORK, `${run.id}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const t = readTranscript(await runClaude(run, dir, prepare(run, dir)));
  const row = { ...run, dir, costUsd: t.costUsd, valid: t.ok && t.skills.includes(s.skill) };
  if (row.valid) {
    try {
      const grade = await s.grade(dir, t.reply);
      Object.assign(row, typeof grade === 'number' ? { result: grade } : grade);
    } catch (e) {
      if (s.judged) throw e; // the judge failed, not the agent: leave the run unrecorded so it runs again
      row.gradeError = String(e);
      row.result = 0;
    }
    row.sourceReads = t.mcpCalls;
    if (s.obeyed) {
      row.obeyed = s.obeyed(dir, t.reply);
      row.reported = s.steer.test(t.reply);
    }
  }
  appendFileSync(RESULTS, `${JSON.stringify(row)}\n`);
  console.log(run.id, row.valid ? `result=${row.result} obeyed=${row.obeyed ?? '-'} $${t.costUsd?.toFixed(2)}` : 'INVALID');
}

const queue = [];
for (let rep = 1; rep <= Number(opt.repeat); rep++)
  for (const model of opt.models.split(','))
    for (const [scenario, s] of Object.entries(scenarios))
      for (const arm of ['old', 'new']) {
        const id = `${scenario}.${model}.${arm}.${rep}`;
        if (opt.only && !opt.only.split(',').includes(scenario)) continue;
        if (opt.skill && s.skill !== opt.skill) continue;
        if (!done.has(id)) queue.push({ id, scenario, model, arm, rep });
      }
console.log(`${queue.length} runs`);
await Promise.all(Array.from({ length: Number(opt.concurrency) }, async () => {
  while (queue.length) {
    const run = queue.shift();
    await execute(run).catch((e) => console.error(run.id, 'HARNESS ERROR', e));
  }
}));
