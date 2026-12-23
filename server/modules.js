// Feature modules plugged into the server (kept in one list so they are easy to see).
import { createProvider } from './ai/provider.js';
import { createChat, pruneChat } from './chat/service.js';
import { createCommentary } from './ai/commentary.js';
import { createAsk } from './ai/ask.js';
import { createSummaries } from './ai/summary.js';
import { createPush } from './extras/push.js';

let provider; // one shared AI provider (or null when AI is off)
const getProvider = () => (provider === undefined ? (provider = createProvider()) : provider);

export const modules = {
  commentary: ({ registry, hub }) => createCommentary({ provider: getProvider(), hub, registry }),
  chat: ({ registry, hub }) => {
    const chat = createChat({ registry, hub, provider: getProvider() });
    const t = setInterval(() => pruneChat().catch(() => {}), 10 * 60 * 1000);
    t.unref();
    return chat;
  },
  ask: ({ registry }) => createAsk({ registry, provider: getProvider() }),
  extras: [
    // G2: AI innings summary with 3 highlights
    ({ hub }) => createSummaries({ provider: getProvider(), hub }),
    // Bonus: wicket push notifications (needs VAPID keys)
    () => createPush(),
  ],
};
