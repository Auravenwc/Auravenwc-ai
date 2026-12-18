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
} from '../../lib/serverCore.ts';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, { status: 405 });
  }

  let caller: VerifiedCaller;
  try {
    caller = await verifyBearerToken(req.headers.get('authorization'));
  } catch {
    return Response.json({ error: 'Please sign in to chat.' }, { status: 401 });
  }

  if (!caller.isOwner) {
    const used = getUserDailyCount(caller.uid);
    if (used >= DAILY_MESSAGE_LIMIT) {
      return Response.json(
        {
          error: `Daily message limit reached (${DAILY_MESSAGE_LIMIT} messages/day). Please try again tomorrow.`,
        },
        { status: 429 }
      );
    }
  }

  let rawMessages: ClientMessage[] | undefined;
  try {
    const body = (await req.json()) as { messages?: ClientMessage[] };
    rawMessages = body?.messages;
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return Response.json({ error: 'Messages array is required.' }, { status: 400 });
  }

  let ai;
  try {
    ai = getGeminiClient();
  } catch (err) {
    return Response.json({ error: formatUpstreamError(err) }, { status: 500 });
  }

  const input = buildInteractionInput(rawMessages);
  const encoder = new TextEncoder();

  const streamBody = new ReadableStream<Uint8Array>({
    async start(controller) {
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
          if (req.signal?.aborted) break;
          if (
            event.event_type === 'step.delta' &&
            event.delta?.type === 'text' &&
            event.delta.text
          ) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`)
            );
          }
        }

        if (!req.signal?.aborted) {
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        }
      } catch (err) {
        const message = formatUpstreamError(err);
        console.error('Netlify Gemini streaming error:', err);
        if (!req.signal?.aborted) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`)
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(streamBody, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  });
};
