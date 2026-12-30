// Grades the valid runs of a tag that have no grade yet. It reads saved files and starts no agent run.
//   node grade.mjs --tag t1
// To grade again, move runs/<tag>/grades.jsonl away and repeat the command.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { askJudge, JUDGE_MODEL, judgePrompt, missingQuotes, parseAnswer } from './judge.mjs';
import { scenarios } from './scenarios.mjs';
import { forEachLimited, positive, readRows, tagFiles } from './store.mjs';
import { readTranscript } from './transcript.mjs';

const { values: opt } = parseArgs({ options: { tag: { type: 'string' }, concurrency: { type: 'string', default: '4' } } });
if (!opt.tag) throw new Error('--tag is required');
const files = tagFiles(opt.tag);
if (!existsSync(files.results)) throw new Error(`no runs in ${files.dir}`);

async function grade(row) {
  const scenario = scenarios[row.scenario];
  // The name of a run holds its arm. The reply can quote it in a path.
  const blind = (text) => text.replaceAll(row.id, 'run');
  const { reply, subagentReports } = readTranscript(files.transcript(row.id));
  const work = {
    reply: blind(reply),
    reports: scenario.doer ? subagentReports.map(blind) : [],
    diff: scenario.doer ? blind(readFileSync(files.diff(row.id), 'utf8')) : '',
  };
  const lists = parseAnswer(await askJudge(judgePrompt(scenario, work)), scenario.defects);
  appendFileSync(files.grades, `${JSON.stringify({ id: row.id, judge: JUDGE_MODEL, ...lists, missingQuotes: missingQuotes(lists, work) })}\n`);
  console.log(row.id, 'graded');
}

const grades = readRows(files.grades);
const queue = [...readRows(files.results).values()].filter((r) => r.valid && !grades.has(r.id));
console.log(`${queue.length} runs to grade`);
const failed = await forEachLimited(queue, positive('concurrency', opt.concurrency), grade);
if (failed) {
  console.error(`${failed} runs stay ungraded. Repeat the command to grade them.`);
  process.exitCode = 1;
}
