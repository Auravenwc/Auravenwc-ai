import {
  DAILY_MESSAGE_LIMIT,
  getUserDailyCount,
  verifyBearerToken,
} from '../../lib/serverCore.ts';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return Response.json({ error: 'Method not allowed.' }, { status: 405 });
  }

  try {
    const caller = await verifyBearerToken(req.headers.get('authorization'));
    const used = getUserDailyCount(caller.uid);
    return Response.json({
      isOwner: caller.isOwner,
      used,
      limit: caller.isOwner ? null : DAILY_MESSAGE_LIMIT,
      remaining: caller.isOwner
        ? null
        : Math.max(0, DAILY_MESSAGE_LIMIT - used),
    });
  } catch {
    return Response.json({ error: 'Please sign in first.' }, { status: 401 });
  }
};
