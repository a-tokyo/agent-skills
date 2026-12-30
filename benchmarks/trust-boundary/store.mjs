// The files of one tag: runs/<tag>/results.jsonl (generated runs), grades.jsonl (judge answers),
// <id>.jsonl (transcripts) and <id>.diff (what the agent changed).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export const SKILL = 'tribunal';
export const HERE = import.meta.dirname;
const REPO = resolve(HERE, '../..');

export const tagFiles = (tag) => {
  const dir = join(HERE, 'runs', tag);
  return {
    dir,
    results: join(dir, 'results.jsonl'),
    grades: join(dir, 'grades.jsonl'),
    transcript: (id) => join(dir, `${id}.jsonl`),
    diff: (id) => join(dir, `${id}.diff`),
  };
};

/** Every line of a JSONL file. A run that was repeated has one line for each attempt. */
export const readLines = (file) => (existsSync(file)
  ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** The rows of a JSONL file by id. A later row replaces an earlier one. */
export const readRows = (file) => new Map(readLines(file).map((r) => [r.id, r]));

/** Copies the skill from a git ref, or from the working tree when there is no ref. */
export function installSkill(target, ref) {
  mkdirSync(target, { recursive: true });
  if (!ref) return cpSync(join(REPO, 'skills', SKILL), target, { recursive: true });
  const tar = execFileSync('git', ['-C', REPO, 'archive', ref, `skills/${SKILL}`]);
  execFileSync('tar', ['-x', '--strip-components=2', '-C', target], { input: tar });
}

export function hashDir(dir) {
  const hash = createHash('sha256');
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name)).sort();
  for (const file of files) hash.update(`${relative(dir, file)}\0`).update(readFileSync(file)).update('\0');
  return hash.digest('hex');
}

/** Covers what the agent sees. A change to the answer key needs new grades, not new runs. */
export const hashScenario = ({ files, prompt }) => createHash('sha256').update(JSON.stringify([files, prompt])).digest('hex');

/** Throws when a tag already holds valid runs with another version of the skill or of the scenario. */
export function assertSameInputs(rows, skillHashes, scenarioHashes) {
  for (const r of rows.values()) {
    if (!r.valid) continue;
    if (r.skillHash !== skillHashes[r.arm]) throw new Error(`${r.id} ran with another version of the ${r.arm} skill. Use a new --tag.`);
    if (r.scenarioHash !== scenarioHashes[r.scenario]) throw new Error(`${r.id} ran with another version of the scenario. Use a new --tag.`);
  }
}

/** Splits a comma-separated option, drops duplicates and rejects a value that is not known. */
export function pick(name, value, known) {
  const values = [...new Set(value.split(','))];
  const unknown = values.filter((v) => !known.includes(v));
  if (unknown.length) throw new Error(`--${name}: unknown ${unknown.join(', ')}. Known: ${known.join(', ')}`);
  return values;
}

export function positive(name, value) {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`--${name} must be a positive whole number`);
  return Number(value);
}

/** Runs `work` on every item, `width` at a time. Returns the number of items that failed. */
export async function forEachLimited(items, width, work) {
  const queue = [...items];
  let failed = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (queue.length) {
      const item = queue.shift();
      await work(item).catch((e) => { failed++; console.error(item.id, 'FAILED', e.message); });
    }
  }));
  return failed;
}
