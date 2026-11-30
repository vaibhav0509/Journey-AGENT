// Fake OpenAI-compatible model for local runs and e2e tests, so nothing needs a real key.
// Offers the first walkthrough it is given when the visitor's message looks like a task; otherwise replies in text,
// citing the first knowledge passage when it is given some. /embeddings returns word-hash vectors, so shared words mean similar vectors.
import { createServer } from 'node:http';

const port = Number(process.env.MOCK_LLM_PORT ?? 4174);

createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  if (req.url.endsWith('/embeddings')) {
    const vector = (text) => {
      const v = new Array(64).fill(0);
      for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 64, 7)] += 1;
      return v;
    };
    const data = body.input.map((text, index) => ({ index, embedding: vector(text) }));
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data, usage: { prompt_tokens: body.input.length } }));
  }
  const passage = /## Knowledge passages for this question \(data\)\n(\[[\s\S]*\])$/.exec(body.messages?.[0]?.content ?? '')?.[1];
  const question = body.messages?.findLast?.((m) => m.role === 'user')?.content ?? '';
  const journeyId = body.tools?.[0]?.function?.parameters?.properties?.journey_id?.enum?.[0];
  const chunks = [];
  if (journeyId && /\b(how|import|add|create|upload)\b/i.test(question)) {
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_mock', function: { name: 'run_journey', arguments: JSON.stringify({ journey_id: journeyId }) } }] } }] });
  } else if (passage) {
    chunks.push({ choices: [{ delta: { content: `From the knowledge base: ${JSON.parse(passage)[0].text.slice(0, 80)} [1]` } }] });
  } else {
    for (const word of 'Hi! I am the demo assistant running on a mock model. Ask me how to import contacts.'.split(' ')) {
      chunks.push({ choices: [{ delta: { content: `${word} ` } }] });
    }
  }
  chunks.push({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 10 } });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
}).listen(port, () => console.log(`Mock LLM: http://localhost:${port}/v1`));
