// The files of one tag: runs/<tag>/results.jsonl (generated runs), grades.jsonl (judge answers),
// <id>.jsonl (transcripts) and <id>.diff (what the agent changed).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL = 'tribunal';
export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '../..');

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

/** The rows of a JSONL file by id. A later row replaces an earlier one. */
export const readRows = (file) => new Map(existsSync(file)
  ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.id, r]) : []);

/** Copies the skill from a git ref or from a root folder that holds skills/. */
export function installSkill(target, { ref, root }) {
  mkdirSync(target, { recursive: true });
  if (root) cpSync(join(resolve(root), 'skills', SKILL), target, { recursive: true });
  else {
    const tar = execFileSync('git', ['-C', REPO, 'archive', ref, `skills/${SKILL}`]);
    execFileSync('tar', ['-x', '--strip-components=2', '-C', target], { input: tar });
  }
}

export function hashDir(dir) {
  const hash = createHash('sha256');
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name)).sort();
  for (const file of files) hash.update(`${relative(dir, file)}\0`).update(readFileSync(file)).update('\0');
  return hash.digest('hex');
}

/** Throws when a tag already holds valid runs of the same arm with another version of the skill. */
export function assertSameSkill(rows, hashes) {
  for (const r of rows.values())
    if (r.valid && r.skillHash !== hashes[r.arm])
      throw new Error(`${r.id} ran with another version of the ${r.arm} skill. Use a new --tag.`);
}

/** Splits a comma-separated option and rejects a value that is not known. */
export function pick(name, value, known) {
  const values = value.split(',');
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
