import { cpSync } from 'node:fs';

const assets = [
  ['src/ai/prompts', 'dist/src/ai/prompts'],
  ['src/channels/alexa/interaction-model.json', 'dist/src/channels/alexa/interaction-model.json'],
  ['prisma/data', 'dist/prisma/data'],
];

for (const [from, to] of assets) {
  cpSync(from, to, { recursive: true });
}
