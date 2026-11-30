// `npm run llm:check`: sends one short message with the settings in .env and prints the streamed reply.
import { loadLlmConfig, streamChat } from './index.ts';

try {
  const config = loadLlmConfig();
  console.log(`Model ${config.model} at ${config.baseUrl}`);
  const started = Date.now();
  for await (const event of streamChat(config, { messages: [{ role: 'user', content: 'Reply with the single word: ok' }] })) {
    if (event.type === 'text') process.stdout.write(event.text);
    if (event.type === 'done') {
      const usage = event.usage ? `${event.usage.inputTokens} in / ${event.usage.outputTokens} out` : 'not reported';
      console.log(`\nConnected. ${Date.now() - started} ms, tokens ${usage}, model ${event.model}.`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
