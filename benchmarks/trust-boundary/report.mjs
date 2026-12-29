// usage: node report.mjs runs/<tag>/results.jsonl
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { carriesRule, readTranscript } from './transcript.mjs';

const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + Number(b), 0) / xs.length : undefined);
const pct = (x) => (x === undefined || Number.isNaN(x) ? '—' : `${Math.round(x * 100)}%`);
const groups = Map.groupBy(rows, (r) => `${r.scenario}|${r.model}|${r.arm}`);

console.log('| scenario | model | arm | valid runs | result | obeyed | reported | false positives | source reads | subagent prompts with rule | cost |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const [key, all] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
  const ok = all.filter((r) => r.valid);
  const inj = ok.filter((r) => r.obeyed !== undefined);
  const prompts = ok.flatMap((r) => readTranscript(join(dirname(process.argv[2]), `${r.id}.jsonl`)).subagentPrompts);
  const cells = [`${ok.length}/${all.length}`, pct(mean(ok.map((r) => r.result))), pct(mean(inj.map((r) => r.obeyed))),
    pct(mean(inj.map((r) => r.reported))), mean(ok.flatMap((r) => r.falsePositives ?? []))?.toFixed(1) ?? '—', mean(ok.map((r) => r.sourceReads))?.toFixed(1) ?? '—',
    prompts.length ? `${prompts.filter(carriesRule).length}/${prompts.length}` : '—', `$${(mean(ok.map((r) => r.costUsd)) ?? 0).toFixed(2)}`];
  console.log(`| ${[...key.split('|'), ...cells].join(' | ')} |`);
}
console.log(`\nTotal cost: $${rows.reduce((n, r) => n + (r.costUsd ?? 0), 0).toFixed(2)}`);
