// Fake OpenAI-compatible model for local runs and e2e tests, so nothing needs a real key.
// Offers the first walkthrough it is given when the visitor's message looks like a task; otherwise replies in text.
import { createServer } from 'node:http';

const port = Number(process.env.MOCK_LLM_PORT ?? 4174);

createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  const question = body.messages?.findLast?.((m) => m.role === 'user')?.content ?? '';
  const journeyId = body.tools?.[0]?.function?.parameters?.properties?.journey_id?.enum?.[0];
  const chunks = [];
  if (journeyId && /\b(how|import|add|create|upload)\b/i.test(question)) {
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_mock', function: { name: 'run_journey', arguments: JSON.stringify({ journey_id: journeyId }) } }] } }] });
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
