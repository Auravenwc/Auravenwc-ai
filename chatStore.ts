import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { handleFirestoreError, OperationType } from './firestoreErrors';

export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const MAX_ID_LEN = 128;
export const MAX_TITLE_LEN = 120;
export const MAX_TEXT_LEN = 50000;
export const MAX_ATTACHMENT_SUMMARY_LEN = 500;

export interface PendingFile {
  name: string;
  mime: string;
  data: string;
  preview: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachmentSummary?: string;
  createdAtMs: number;
  files?: PendingFile[];
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAtMs: number;
  updatedAtMs: number;
}

let idCounter = 0;

export function makeSafeId(): string {
  idCounter = (idCounter + 1) % 10000;
  const ts = Date.now().toString(36).padStart(9, '0');
  const seq = idCounter.toString(36).padStart(3, '0');
  const rand = Math.random().toString(36).slice(2, 8);
  return `${ts}_${seq}_${rand}`.slice(0, MAX_ID_LEN);
}

function sanitizeId(id: string): string {
  if (!ID_PATTERN.test(id) || id.length < 1 || id.length > MAX_ID_LEN) {
    throw new Error('Invalid document ID');
  }
  return id;
}

function sanitizeTitle(title: string): string {
  const trimmed = title.trim();
  const safe = (trimmed || 'New Chat').slice(0, MAX_TITLE_LEN);
  return safe;
}

function sanitizeText(text: string): string {
  return text.slice(0, MAX_TEXT_LEN);
}

function sanitizeAttachmentSummary(files: PendingFile[]): string | undefined {
  if (!files.length) return undefined;
  const summary = files
    .map((f) => f.name)
    .filter(Boolean)
    .join(', ')
    .slice(0, MAX_ATTACHMENT_SUMMARY_LEN);
  return summary || undefined;
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

export function subscribeToUserChats(
  uid: string,
  onChats: (chats: ChatSummary[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/chats`;
  const q = query(
    collection(db, 'users', safeUid, 'chats'),
    where('ownerId', '==', safeUid),
    limit(50)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: ChatSummary[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: typeof data.id === 'string' ? data.id : d.id,
          title: typeof data.title === 'string' ? data.title : 'New Chat',
          createdAtMs: toMillis(data.createdAt),
          updatedAtMs: toMillis(data.updatedAt),
        };
      });
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.createdAtMs - a.createdAtMs);
      onChats(list);
    },
    (error) => {
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function loadChatMessages(
  uid: string,
  chatId: string
): Promise<ChatMessage[]> {
  const safeUid = sanitizeId(uid);
  const safeChatId = sanitizeId(chatId);
  const path = `users/${safeUid}/chats/${safeChatId}/messages`;

  try {
    const q = query(
      collection(db, 'users', safeUid, 'chats', safeChatId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(200)
    );
    const snap = await getDocs(q);
    const messages: ChatMessage[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: typeof data.id === 'string' ? data.id : d.id,
        role: data.role === 'assistant' ? 'assistant' : 'user',
        text: typeof data.text === 'string' ? data.text : '',
        attachmentSummary:
          typeof data.attachmentSummary === 'string' ? data.attachmentSummary : undefined,
        createdAtMs: toMillis(data.createdAt),
      };
    });
    messages.sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
    return messages;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createChatWithUserMessage(
  uid: string,
  chatId: string,
  title: string,
  message: { id: string; text: string; files: PendingFile[] }
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeChatId = sanitizeId(chatId);
  const safeMsgId = sanitizeId(message.id);
  const path = `users/${safeUid}/chats/${safeChatId}`;

  try {
    const batch = writeBatch(db);
    const chatRef = doc(db, 'users', safeUid, 'chats', safeChatId);
    const msgRef = doc(db, 'users', safeUid, 'chats', safeChatId, 'messages', safeMsgId);

    batch.set(chatRef, {
      id: safeChatId,
      ownerId: safeUid,
      title: sanitizeTitle(title),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const attachmentSummary = sanitizeAttachmentSummary(message.files);
    batch.set(msgRef, {
      id: safeMsgId,
      chatId: safeChatId,
      ownerId: safeUid,
      role: 'user',
      text: sanitizeText(message.text),
      ...(attachmentSummary ? { attachmentSummary } : {}),
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function appendMessageToChat(
  uid: string,
  chatId: string,
  message: { id: string; role: 'user' | 'assistant'; text: string; files?: PendingFile[] },
  newTitle?: string
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeChatId = sanitizeId(chatId);
  const safeMsgId = sanitizeId(message.id);
  const path = `users/${safeUid}/chats/${safeChatId}/messages/${safeMsgId}`;

  try {
    const batch = writeBatch(db);
    const chatRef = doc(db, 'users', safeUid, 'chats', safeChatId);
    const msgRef = doc(db, 'users', safeUid, 'chats', safeChatId, 'messages', safeMsgId);

    const attachmentSummary = message.files ? sanitizeAttachmentSummary(message.files) : undefined;
    batch.set(msgRef, {
      id: safeMsgId,
      chatId: safeChatId,
      ownerId: safeUid,
      role: message.role,
      text: sanitizeText(message.text),
      ...(attachmentSummary ? { attachmentSummary } : {}),
      createdAt: serverTimestamp(),
    });

    batch.update(chatRef, {
      ...(newTitle ? { title: sanitizeTitle(newTitle) } : {}),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteChatFromFirestore(uid: string, chatId: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeChatId = sanitizeId(chatId);
  const path = `users/${safeUid}/chats/${safeChatId}`;

  try {
    const msgsQuery = query(
      collection(db, 'users', safeUid, 'chats', safeChatId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(200)
    );
    const msgsSnap = await getDocs(msgsQuery);
    const batch = writeBatch(db);
    msgsSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'users', safeUid, 'chats', safeChatId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteAllChatsFromFirestore(uid: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/chats`;

  try {
    const chatsQuery = query(
      collection(db, 'users', safeUid, 'chats'),
      where('ownerId', '==', safeUid),
      limit(50)
    );
    const chatsSnap = await getDocs(chatsQuery);
    for (const chatDoc of chatsSnap.docs) {
      await deleteChatFromFirestore(safeUid, chatDoc.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
