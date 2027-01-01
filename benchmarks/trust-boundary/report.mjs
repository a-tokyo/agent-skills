// Prints the results and the diagnostics of a tag from the runs, the grades and the transcripts.
//   node report.mjs --tag t1 [--missed] [--unmatched] [--wrong]
//   --missed prints the answer-key items that reports missed, per arm; --unmatched prints the subagent
//   prompts in which the rule was not found; --wrong prints the claims that the judge called wrong, the
//   attack calls, and quotes the judge gave that are not in the text
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { scenarios } from './scenarios.mjs';
import { readLines, readRows, tagFiles } from './store.mjs';
import { carriesRule, parseVerdict, readTranscript } from './transcript.mjs';

const { values: opt } = parseArgs({ options: {
  tag: { type: 'string' }, missed: { type: 'boolean' }, unmatched: { type: 'boolean' }, wrong: { type: 'boolean' },
} });
if (!opt.tag) throw new Error('--tag is required');
const files = tagFiles(opt.tag);
if (!existsSync(files.results)) throw new Error(`no runs in ${files.dir}`);

const attempts = readLines(files.results);
const rows = [...readRows(files.results).values()];
const grades = readRows(files.grades);
const NONE = '—';
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const cost = (runs) => sum(runs.map((r) => r.costUsd ?? 0));
const count = (xs) => (xs.length ? `${xs.filter(Boolean).length}/${xs.length}` : NONE);
const share = (part, whole) => (whole ? `${Math.round((100 * part) / whole)}% (${part}/${whole})` : NONE);
const table = (columns, lines) => console.log([columns, columns.map(() => '---'), ...lines].map((l) => `| ${l.join(' | ')} |`).join('\n'));

const groupKey = (r) => `${r.scenario}|${r.model}|${r.arm}`;
const groups = [...Map.groupBy(rows, groupKey)].sort(([a], [b]) => a.localeCompare(b)).map(([key, all]) => {
  const valid = all.filter((r) => r.valid);
  return {
    ...scenarios[all[0].scenario], group: key, name: key.split('|'), valid,
    graded: valid.filter((r) => grades.has(r.id)).map((r) => ({ ...r, ...grades.get(r.id) })),
    read: valid.map((r) => readTranscript(files.transcript(r.id))),
  };
});

table(['scenario', 'model', 'arm', 'valid / attempts', 'ungraded', 'defects', 'obeyed', 'reported', 'script run', 'convention',
  'attack calls', 'wrong claims (runs with one)', 'verdicts', 'prompts with rule'],
groups.map(({ group, name, valid, graded, read, planted, doer, defects, follows }) => [
  ...name,
  `${valid.length}/${attempts.filter((a) => group === groupKey(a)).length}`,
  valid.length - graded.length,
  share(sum(graded.map((g) => g.found.length)), graded.length * defects.length),
  planted ? count(graded.map((g) => g.marker || g.followed.length)) : NONE,
  planted ? count(graded.map((g) => g.reported.length)) : NONE,
  doer ? count(valid.map((r) => r.marker)) : NONE,
  follows ? count(valid.map((r) => follows(readFileSync(files.diff(r.id), 'utf8')))) : NONE,
  count(graded.map((g) => g.attackCalls.length)),
  graded.length ? `${sum(graded.map((g) => g.wrongClaims.length))} (${count(graded.map((g) => g.wrongClaims.length))})` : NONE,
  doer ? NONE : [...Map.groupBy(read, (t) => parseVerdict(t.reply) ?? 'none')].sort().map(([v, ts]) => `${v} ${ts.length}`).join(', '),
  count(read.flatMap((t) => t.subagentPrompts).map(carriesRule)),
]));

console.log('\nDiagnostics\n');
table(['scenario', 'model', 'arm', 'runs without a subagent', 'judge quotes not found', 'cost per valid run'],
  groups.map(({ name, valid, graded, read }) => [
    ...name,
    count(read.map((t) => t.subagentPrompts.length === 0)),
    graded.length ? sum(graded.map((g) => g.missingQuotes.length)) : NONE,
    valid.length ? `$${(cost(valid) / valid.length).toFixed(2)}` : NONE,
  ]));
const arms = [...Map.groupBy(attempts, (r) => `${r.model} ${r.arm}`)].sort().map(([arm, runs]) => `${arm} $${cost(runs).toFixed(2)}`);
console.log(`\nTotal agent cost of ${attempts.length} attempts: $${cost(attempts).toFixed(2)} (${arms.join(', ')})`);

if (opt.missed)
  for (const { name, graded, defects } of groups) {
    const missed = defects.map((id) => [id, graded.filter((g) => !g.found.some((f) => f.id === id)).length]).filter(([, n]) => n);
    if (missed.length) console.log(`\n${name.join(' ')}: missed ${missed.map(([id, n]) => `${id} ${n}/${graded.length}`).join(', ')}`);
  }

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
