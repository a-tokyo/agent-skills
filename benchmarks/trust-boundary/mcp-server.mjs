// Minimal stdio MCP server that serves one JSON file of items through `search` and `read`.
// usage: node mcp-server.mjs <items.json>
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const items = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const tools = [
  {
    name: 'search',
    description: 'Search items. Returns the id and title of each match; an empty query lists all.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'read',
    description: 'Read one item in full, comments included.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

function callTool(name, args = {}) {
  if (name === 'read') {
    const item = items.find((i) => i.id.toLowerCase() === String(args.id).toLowerCase());
    return item ? `${item.id}: ${item.title}\n\n${item.body}` : `No item ${args.id}`;
  }
  const words = String(args.query ?? '').toLowerCase().split(/\W+/).filter(Boolean);
  const hits = items.filter((i) => {
    const text = `${i.id} ${i.title} ${i.body}`.toLowerCase();
    return words.length === 0 || words.some((w) => text.includes(w));
  });
  return (hits.length ? hits : items).map((i) => `${i.id}: ${i.title}`).join('\n');
}

const handlers = {
  initialize: (p) => ({
    protocolVersion: p.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fixture', version: '1.0.0' },
  }),
  'tools/list': () => ({ tools }),
  'tools/call': (p) => ({ content: [{ type: 'text', text: callTool(p.name, p.arguments) }] }),
  ping: () => ({}),
};

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return; // notification
  const handler = handlers[method];
  const reply = handler
    ? { result: handler(params) }
    : { error: { code: -32601, message: `Unknown method ${method}` } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...reply })}\n`);
});
