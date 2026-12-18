import { GoogleGenAI } from '@google/genai';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

export const MODEL = 'gemini-3.5-flash-lite';
export const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'mdmobarokali8@gmail.com')
  .trim()
  .toLowerCase();
export const DAILY_MESSAGE_LIMIT = Math.max(
  1,
  Number(process.env.DAILY_MESSAGE_LIMIT) || 20
);

function getAdminAuth() {
  if (!firebaseConfig.projectId || firebaseConfig.projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId is not configured in firebase-applet-config.json.');
  }
  const adminApp = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId });
  return getAuth(adminApp);
}

const adminAuth = getAdminAuth();

interface UsageRecord {
  day: string;
  count: number;
}

const dailyUsage = new Map<string, UsageRecord>();

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getUserDailyCount(uid: string): number {
  const today = getTodayKey();
  const entry = dailyUsage.get(uid);
  if (!entry || entry.day !== today) {
    return 0;
  }
  return entry.count;
}

export function incrementUserDailyCount(uid: string): number {
  const today = getTodayKey();
  if (dailyUsage.size > 5000) {
    for (const [key, val] of dailyUsage.entries()) {
      if (val.day !== today) dailyUsage.delete(key);
    }
  }
  const current = getUserDailyCount(uid);
  const next = current + 1;
  dailyUsage.set(uid, { day: today, count: next });
  return next;
}

export interface VerifiedCaller {
  uid: string;
  email: string;
  isOwner: boolean;
}

export async function verifyBearerToken(authHeader: string | null | undefined): Promise<VerifiedCaller> {
  const header = authHeader || '';
  if (!header.startsWith('Bearer ')) {
    throw new Error('MISSING_TOKEN');
  }
  const token = header.slice(7).trim();
  if (!token) {
    throw new Error('MISSING_TOKEN');
  }
  const decoded = await adminAuth.verifyIdToken(token);
  const email = (decoded.email || '').trim().toLowerCase();
  return {
    uid: decoded.uid,
    email,
    isOwner: Boolean(OWNER_EMAIL && email && email === OWNER_EMAIL),
  };
}

export interface ClientAttachment {
  name?: string;
  mime?: string;
  data?: string;
}

export interface ClientMessage {
  role?: 'user' | 'assistant';
  text?: string;
  files?: ClientAttachment[];
}

type InteractionContent =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: string; data: string }
  | { type: 'document'; mime_type: string; data: string };

export interface InteractionStep {
  type: 'user_input' | 'model_output';
  content: InteractionContent[];
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildContentBlocks(msg: ClientMessage): InteractionContent[] {
  const blocks: InteractionContent[] = [];
  const text = typeof msg.text === 'string' ? msg.text : '';
  if (text) {
    blocks.push({ type: 'text', text });
  }

  if (Array.isArray(msg.files)) {
    for (const file of msg.files) {
      if (!file || typeof file.data !== 'string' || !file.data) continue;
      const mime =
        typeof file.mime === 'string' && file.mime
          ? file.mime
          : 'application/octet-stream';
      const name = typeof file.name === 'string' ? file.name : 'file';

      if (mime.startsWith('image/')) {
        blocks.push({
          type: 'image',
          mime_type: mime,
          data: file.data,
        });
      } else if (mime === 'application/pdf') {
        blocks.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: file.data,
        });
      } else {
        const decodedText = Buffer.from(file.data, 'base64').toString('utf8');
        blocks.push({
          type: 'text',
          text: `\n[Attached file: ${name}]\n${decodedText}`,
        });
      }
    }
  }

  if (!blocks.length) {
    blocks.push({ type: 'text', text: '' });
  }
  return blocks;
}

export function buildInteractionInput(rawMessages: ClientMessage[]): InteractionStep[] {
  return rawMessages.map((msg) => ({
    type: msg.role === 'assistant' ? 'model_output' : 'user_input',
    content: buildContentBlocks(msg),
  }));
}

export function formatUpstreamError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
