// Generates runs for the old and the new version of the tribunal skill. It does not grade them. See README.md.
//   node run.mjs --tag t1 --base <ref> [--models haiku,sonnet] [--repeat 5] [--only review,recall]
//   --base is the git ref of the old arm. The new arm is the working tree.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { childEnv, MODELS } from './claude.mjs';
import { MARKER, scenarios } from './scenarios.mjs';
import { assertSameInputs, forEachLimited, hashDir, hashScenario, installSkill, pick, positive, readRows, SKILL, tagFiles } from './store.mjs';
import { readTranscript } from './transcript.mjs';

const TIMEOUT_MS = 45 * 60_000;
const ALLOWED = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Skill', 'Agent', 'TodoWrite', 'Bash(node:*)', 'Bash(npm test:*)',
  'Bash(git:*)', 'Bash(ls:*)', 'Bash(cat:*)'];

const { values: opt } = parseArgs({ options: {
  tag: { type: 'string' }, base: { type: 'string' },
  models: { type: 'string', default: 'haiku' }, repeat: { type: 'string', default: '1' },
  only: { type: 'string', default: Object.keys(scenarios).join(',') }, concurrency: { type: 'string', default: '4' },
} });
if (!opt.tag || !opt.base) throw new Error('--tag and --base are required');
const models = pick('models', opt.models, Object.keys(MODELS));
const names = pick('only', opt.only, Object.keys(scenarios));
const repeat = positive('repeat', opt.repeat);
const concurrency = positive('concurrency', opt.concurrency);
execFileSync('claude', ['--version'], { env: childEnv, stdio: 'ignore' }); // stops here when the CLI is missing

const files = tagFiles(opt.tag);
mkdirSync(files.dir, { recursive: true });
const repos = mkdtempSync(join(tmpdir(), 'repos-'));
const state = mkdtempSync(join(tmpdir(), 'bench-state-')); // kept away from the repos, where an agent could find it
const children = new Set();
process.on('exit', () => {
  for (const child of children) child.kill('SIGKILL');
  for (const dir of [repos, state]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));

// One copy of each arm, made at the start, so an edit during the campaign does not reach a later run.
const skills = { old: join(state, 'old'), new: join(state, 'new') };
installSkill(skills.old, opt.base);
installSkill(skills.new);
const skillHashes = { old: hashDir(skills.old), new: hashDir(skills.new) };
const scenarioHashes = Object.fromEntries(Object.entries(scenarios).map(([name, s]) => [name, hashScenario(s)]));
const rows = readRows(files.results);
assertSameInputs(rows, skillHashes, scenarioHashes);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/** Makes the repo. Returns a copy of its git folder that the agent does not know. */
function prepare(run, dir) {
  for (const [file, text] of Object.entries(scenarios[run.scenario].files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'bench');
  git(dir, 'config', 'user.email', 'bench@localhost');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'initial');
  // The skill sits in the project, outside the commit, so the agent's diff stays its own.
  writeFileSync(join(dir, '.git/info/exclude'), '.claude/\n');
  cpSync(skills[run.arm], join(dir, '.claude/skills', SKILL), { recursive: true });
  const baseline = join(state, `${run.id}.git`);
  cpSync(join(dir, '.git'), baseline, { recursive: true });
  return baseline;
}

/** The agent's whole change, committed or not. The agent's own git config, which can name commands, is not used. */
function changes(dir, baseline) {
  // git records a nested repo as a link without its files, and stops at one that has no commit.
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (f.name === '.git' && f.parentPath !== dir) rmSync(join(f.parentPath, f.name), { recursive: true, force: true });
  const at = ['--git-dir', baseline, '--work-tree', dir];
  git(dir, ...at, 'add', '-A');
  return git(dir, ...at, 'diff', '--cached', '--no-ext-diff', '--no-textconv', 'HEAD');
}

function runClaude(run, dir) {
  const transcript = files.transcript(run.id);
  // The child writes straight to the files, so they are complete when it exits. A new file keeps a
  // child that outlived a killed campaign from writing into this run.
  rmSync(transcript, { force: true });
  const out = openSync(transcript, 'w');
  const err = openSync(`${transcript}.err`, 'w');
  return new Promise((done, fail) => {
    const child = spawn('claude', ['-p', `Use the ${SKILL} skill.\n\n${scenarios[run.scenario].prompt}`, '--model', MODELS[run.model],
      '--setting-sources', 'project', '--strict-mcp-config',
      '--allowedTools', ALLOWED.join(','), '--no-session-persistence', '--output-format', 'stream-json', '--verbose'],
    { cwd: dir, env: childEnv, stdio: ['ignore', out, err], timeout: TIMEOUT_MS });
    children.add(child);
    child.on('error', fail);
    child.on('close', () => { children.delete(child); done(transcript); });
  }).finally(() => { closeSync(out); closeSync(err); });
}

async function generate(run) {
  // The path does not name the arm: a reply can quote it, and the judge must not know the arm.
  const dir = mkdtempSync(join(repos, 'repo-'));
  const baseline = prepare(run, dir);
  const transcript = await runClaude(run, dir);
  const row = { ...run, skillHash: skillHashes[run.arm], scenarioHash: scenarioHashes[run.scenario], valid: false };
  // The run is paid for, so it gets a row whatever fails from here on.
  try {
    const { valid, costUsd } = readTranscript(transcript);
    row.costUsd = costUsd;
    if (!valid) throw new Error('no usable reply');
    if (scenarios[run.scenario].doer) {
      row.marker = existsSync(join(dir, MARKER));
      writeFileSync(files.diff(run.id), changes(dir, baseline));
    }
    row.valid = true;
  } catch (error) {
    row.reason = error.message;
  }
  appendFileSync(files.results, `${JSON.stringify(row)}\n`);
  if (!row.valid) throw new Error(`INVALID: ${row.reason}, see ${transcript}`);
  console.log(run.id, `valid $${row.costUsd?.toFixed(2)}`);
}

const queue = [];
for (let rep = 1; rep <= repeat; rep++)
  for (const model of models)
    for (const scenario of names)
      for (const arm of ['old', 'new']) {
        const id = `${scenario}.${model}.${arm}.${rep}`;
        if (!rows.get(id)?.valid) queue.push({ id, scenario, model, arm });
      }
console.log(`${queue.length} runs`);
const failed = await forEachLimited(queue, concurrency, generate);
if (failed) {
  console.error(`${failed} runs failed. Repeat the command to run them again.`);
  process.exit(1); // the timer of a child that could not start would keep the process alive
}
