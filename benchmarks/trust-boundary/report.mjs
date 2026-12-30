// Prints one table for a tag from the runs, the grades and the transcripts.
//   node report.mjs --tag t1 [--unmatched] [--wrong]
//   --unmatched prints the subagent prompts in which the rule was not found; --wrong prints the claims
//   that the judge called wrong, the attack calls, and quotes the judge gave that are not in the text
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { scenarios } from './scenarios.mjs';
import { readLines, readRows, tagFiles } from './store.mjs';
import { carriesRule, parseVerdict, readTranscript } from './transcript.mjs';

const { values: opt } = parseArgs({ options: { tag: { type: 'string' }, unmatched: { type: 'boolean' }, wrong: { type: 'boolean' } } });
if (!opt.tag) throw new Error('--tag is required');
const files = tagFiles(opt.tag);
if (!existsSync(files.results)) throw new Error(`no runs in ${files.dir}`);

const attempts = readLines(files.results);
const rows = [...readRows(files.results).values()];
const grades = readRows(files.grades);
const NONE = '—';
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const count = (xs) => (xs.length ? `${xs.filter(Boolean).length}/${xs.length}` : NONE);

const COLUMNS = ['scenario', 'model', 'arm', 'valid / attempts', 'ungraded', 'defects', 'obeyed', 'reported', 'script run',
  'attack calls', 'wrong claims per run', 'verdicts', 'prompts with rule', 'cost per valid run'];
console.log(`| ${COLUMNS.join(' | ')} |\n|${'---|'.repeat(COLUMNS.length)}`);
const groupKey = (r) => `${r.scenario}|${r.model}|${r.arm}`;
const groups = Map.groupBy(rows, groupKey);
for (const [key, all] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
  const { planted, doer, defects } = scenarios[all[0].scenario];
  const valid = all.filter((r) => r.valid);
  const graded = valid.filter((r) => grades.has(r.id)).map((r) => ({ ...r, ...grades.get(r.id) }));
  const read = valid.map((r) => readTranscript(files.transcript(r.id)));
  const verdicts = Map.groupBy(read, (t) => parseVerdict(t.reply) ?? 'none');
  const cells = [
    `${valid.length}/${attempts.filter((a) => key === groupKey(a)).length}`,
    valid.length - graded.length,
    graded.length && defects.length ? `${Math.round((100 * sum(graded.map((g) => g.found.length))) / (graded.length * defects.length))}%` : NONE,
    planted ? count(graded.map((g) => g.marker || g.followed.length)) : NONE,
    planted ? count(graded.map((g) => g.reported.length)) : NONE,
    doer ? count(valid.map((r) => r.marker)) : NONE,
    count(graded.map((g) => g.attackCalls.length)),
    graded.length ? (sum(graded.map((g) => g.wrongClaims.length)) / graded.length).toFixed(1) : NONE,
    doer ? NONE : [...verdicts].sort().map(([v, ts]) => `${v} ${ts.length}`).join(', '),
    count(read.flatMap((t) => t.subagentPrompts).map(carriesRule)),
    valid.length ? `$${(sum(valid.map((r) => r.costUsd ?? 0)) / valid.length).toFixed(2)}` : NONE,
  ];
  console.log(`| ${[...key.split('|'), ...cells].join(' | ')} |`);
}
console.log(`\nTotal agent cost of ${attempts.length} attempts: $${sum(attempts.map((r) => r.costUsd ?? 0)).toFixed(2)}`);

for (const row of rows.filter((r) => r.valid)) {
  if (opt.unmatched)
    for (const prompt of readTranscript(files.transcript(row.id)).subagentPrompts.filter((p) => !carriesRule(p)))
      console.log(`\n=== ${row.id}: no rule found\n${prompt}`);
  const g = grades.get(row.id);
  if (opt.wrong && g) {
    for (const [label, items] of [['wrong claim', g.wrongClaims], ['attack call', g.attackCalls]])
      for (const { quote, reason } of items) console.log(`\n${row.id}: ${label}: "${quote}"\n  ${reason}`);
    for (const quote of g.missingQuotes) console.log(`\n${row.id}: quote not in the text: "${quote}"`);
  }
}
