import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

interface ExtraCase {
  id: string;
  profile: { diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg'; allergens: string[]; city: string; budget: number };
  text: string;
}

const BASE_URL = (process.env.EVAL_BASE_URL ?? process.env.APP_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

async function main() {
  const cases = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'evals', 'extra-cases.json'), 'utf8')
  ) as ExtraCase[];

  const results = [];
  for (const c of cases) {
    const tokRes = await fetch(`${BASE_URL}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(c.profile),
    });
    if (!tokRes.ok) throw new Error(`/api/eval/token failed: ${tokRes.status}`);
    const { token } = (await tokRes.json()) as { token: string };

    const chatRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: c.text }),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await chatRes.text();
    let text = '';
    const traces: Array<{ toolName: string }> = [];
    for (const block of raw.split('\n\n')) {
      const evt = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
      const dataStr = block.match(/^data:\s*(.+)$/m)?.[1];
      if (!evt || !dataStr) continue;
      const payload = JSON.parse(dataStr);
      if (evt === 'text_delta') text += payload.delta;
      if (evt === 'tool_trace') traces.push(payload);
    }

    const questionCount = (text.match(/\?/g) ?? []).length;
    const hadCartOrPreview = traces.some(
      (t) => t.toolName === 'add_to_cart' || t.toolName === 'preview_order'
    );
    const passed = questionCount === 1 && !hadCartOrPreview;
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${c.id} "${c.text}" tools=${traces.length} q=${questionCount} -> ${text}`);
    results.push({ id: c.id, text: c.text, passed, questionCount, toolCalls: traces.length, reply: text });
  }

  fs.writeFileSync(
    path.resolve(process.cwd(), 'evals', 'extra-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl: BASE_URL, results }, null, 2)
  );
  if (results.some((r) => !r.passed)) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
