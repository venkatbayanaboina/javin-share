import mdns from 'multicast-dns';
import type { logger as Logger } from './logger.ts';

interface Question {
  name: string;
  type: string;
}

export function startMdnsResponder(
  customHost: string | null,
  localIP: string,
  logger?: typeof Logger,
) {
  if (!customHost || !customHost.toLowerCase().endsWith('.local')) {
    return null;
  }

  try {
    const mdnsInstance = mdns();

    mdnsInstance.on('query', (query: { questions?: Question[] }) => {
      if (!query.questions) return;

      const targetHost = customHost.toLowerCase();

      query.questions.forEach((q) => {
        const queryName = q.name.endsWith('.') ? q.name.slice(0, -1) : q.name;

        if (q.type === 'A' && queryName.toLowerCase() === targetHost) {
          if (logger) {
            logger.info(`mDNS: Query received for ${q.name}, answering with IP ${localIP}`);
          }

          mdnsInstance.respond({
            answers: [
              {
                name: q.name,
                type: 'A',
                ttl: 120,
                data: localIP,
              },
            ],
          });
        }
      });
    });

    if (logger) {
      logger.info(`mDNS responder active for local name: ${customHost}`);
    }
    return mdnsInstance;
  } catch (err) {
    if (logger) {
      logger.error('Failed to initialize mDNS responder:', err);
    }
    return null;
  }
}
