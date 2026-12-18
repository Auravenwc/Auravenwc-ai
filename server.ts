import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildInteractionInput,
  DAILY_MESSAGE_LIMIT,
  formatUpstreamError,
  getGeminiClient,
  getUserDailyCount,
  incrementUserDailyCount,
  MODEL,
  verifyBearerToken,
  type ClientMessage,
  type VerifiedCaller,
} from './lib/serverCore.ts';
import { buildProjectZipBuffer } from './lib/zipBuilder.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/usage', async (req, res) => {
    try {
      const caller = await verifyBearerToken(req.headers.authorization);
      const used = getUserDailyCount(caller.uid);
      res.json({
        isOwner: caller.isOwner,
        used,
        limit: caller.isOwner ? null : DAILY_MESSAGE_LIMIT,
        remaining: caller.isOwner
          ? null
          : Math.max(0, DAILY_MESSAGE_LIMIT - used),
      });
    } catch {
      res.status(401).json({ error: 'Please sign in first.' });
    }
  });

  app.get('/api/export', async (req, res) => {
    let caller: VerifiedCaller;
    try {
      caller = await verifyBearerToken(req.headers.authorization);
    } catch {
      res.status(401).json({ error: 'Please sign in first.' });
      return;
    }
    if (!caller.isOwner) {
      res.status(403).json({ error: 'Only the app owner can export project files.' });
      return;
    }
    try {
      const zipBuffer = buildProjectZipBuffer(__dirname);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="auraven-ai-netlify.zip"'
      );
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: formatUpstreamError(err) });
    }
  });

  app.post('/api/chat', async (req, res) => {
    let caller: VerifiedCaller;
    try {
      caller = await verifyBearerToken(req.headers.authorization);
    } catch {
      res.status(401).json({ error: 'Please sign in to chat.' });
      return;
    }

    if (!caller.isOwner) {
      const used = getUserDailyCount(caller.uid);
      if (used >= DAILY_MESSAGE_LIMIT) {
        res.status(429).json({
          error: `Daily message limit reached (${DAILY_MESSAGE_LIMIT} messages/day). Please try again tomorrow.`,
        });
        return;
      }
    }

    const body = req.body as { messages?: ClientMessage[] } | undefined;
    const rawMessages = body?.messages;

    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      res.status(400).json({ error: 'Messages array is required.' });
      return;
    }

    let ai;
    try {
      ai = getGeminiClient();
    } catch (err) {
      res.status(500).json({ error: formatUpstreamError(err) });
      return;
    }

    const input = buildInteractionInput(rawMessages);

    let clientClosed = false;
    req.on('close', () => {
      clientClosed = true;
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    try {
      const stream = await ai.interactions.create({
        model: MODEL,
        input,
        system_instruction: 'You are Auraven AI, a helpful AI assistant.',
        generation_config: { thinking_level: 'minimal' },
        stream: true,
        store: false,
      });

      if (!caller.isOwner) {
        incrementUserDailyCount(caller.uid);
      }

      for await (const event of stream) {
        if (clientClosed) break;
        if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'text' &&
          event.delta.text
        ) {
          res.write(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`);
        }
      }

      if (!clientClosed) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err) {
      const message = formatUpstreamError(err);
      console.error('Gemini API streaming error:', err);
      if (!clientClosed) {
        res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
