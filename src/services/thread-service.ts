import { and, asc, desc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import type { ThreadConstraints, ToolTraceEntry } from '@/db/schema';
import { generateId } from '@/lib/confirmation';
import { TwiggyError } from '@/lib/errors';
import {
  extractChatSafetyTightenings,
  tightenAllergens,
  tightenDiet,
} from '@/lib/safety';
import { getUserProfile } from './user-service';

export async function createThread(userId: string, title = 'New order chat') {
  const db = getDb();
  const id = generateId('thr');
  const rows = await db
    .insert(schema.chatThreads)
    .values({
      id,
      userId,
      title: title.slice(0, 80),
      constraints: {},
    })
    .returning();
  return rows[0];
}

export async function listThreads(userId: string) {
  const db = getDb();
  return db
    .select()
    .from(schema.chatThreads)
    .where(eq(schema.chatThreads.userId, userId))
    .orderBy(desc(schema.chatThreads.updatedAt))
    .limit(30);
}

export async function getThreadForUser(userId: string, threadId: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.chatThreads)
    .where(and(eq(schema.chatThreads.id, threadId), eq(schema.chatThreads.userId, userId)))
    .limit(1);

  if (rows.length === 0) {
    throw new TwiggyError({
      code: 'THREAD_NOT_FOUND',
      message: 'Chat thread not found.',
      status: 404,
      nextAction: 'Start a new chat thread.',
    });
  }
  return rows[0];
}

export async function getThreadMessages(userId: string, threadId: string) {
  await getThreadForUser(userId, threadId);
  const db = getDb();
  return db
    .select()
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.threadId, threadId))
    .orderBy(asc(schema.chatMessages.createdAt));
}

export async function recordUserMessageAndTighten(
  userId: string,
  threadId: string,
  content: string
): Promise<{
  messageId: string;
  constraints: ThreadConstraints;
  previousPreview: ThreadConstraints['previewShown'];
  previousPendingAck: ThreadConstraints['pendingAck'];
  messageCountBefore: number;
}> {
  const db = getDb();
  const thread = await getThreadForUser(userId, threadId);
  const profile = await getUserProfile(userId);
  const existingMessages = await db
    .select({ id: schema.chatMessages.id })
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.threadId, threadId));

  const extracted = extractChatSafetyTightenings(content);
  const current = thread.constraints ?? {};
  const previousPreview = current.previewShown ?? null;
  const previousPendingAck = current.pendingAck ?? null;

  const nextDiet = tightenDiet(
    profile.diet,
    tightenDiet(current.diet ?? profile.diet, extracted.diet)
  );
  const nextAllergens = tightenAllergens(
    profile.allergens,
    tightenAllergens(current.allergens ?? [], extracted.allergens)
  );

  const nextConstraints: ThreadConstraints = {
    ...current,
    diet: nextDiet,
    allergens: nextAllergens,
    budget: extracted.budget ?? current.budget ?? null,
    // Keep previousPreview intact so Genie can check whether preview was shown in an earlier turn
    previewShown: previousPreview,
    pendingAck: previousPendingAck,
  };

  const title =
    existingMessages.length === 0 ? content.trim().slice(0, 60) || 'New order chat' : thread.title;

  await db
    .update(schema.chatThreads)
    .set({
      title,
      constraints: nextConstraints,
      updatedAt: new Date(),
    })
    .where(eq(schema.chatThreads.id, threadId));

  const messageId = generateId('msg');
  await db.insert(schema.chatMessages).values({
    id: messageId,
    threadId,
    role: 'user',
    content,
    toolTraces: [],
    metadata: {},
  });

  return {
    messageId,
    constraints: nextConstraints,
    previousPreview,
    previousPendingAck,
    messageCountBefore: existingMessages.length,
  };
}

export async function recordAssistantMessage(params: {
  threadId: string;
  content: string;
  toolTraces: ToolTraceEntry[];
  constraintsPatch?: Partial<ThreadConstraints>;
  metadata?: Record<string, unknown>;
}) {
  const db = getDb();
  const messageId = generateId('msg');

  await db.insert(schema.chatMessages).values({
    id: messageId,
    threadId: params.threadId,
    role: 'assistant',
    content: params.content,
    toolTraces: params.toolTraces,
    metadata: params.metadata ?? {},
  });

  if (params.constraintsPatch) {
    const rows = await db
      .select({ constraints: schema.chatThreads.constraints })
      .from(schema.chatThreads)
      .where(eq(schema.chatThreads.id, params.threadId))
      .limit(1);
    const merged: ThreadConstraints = {
      ...(rows[0]?.constraints ?? {}),
      ...params.constraintsPatch,
    };
    await db
      .update(schema.chatThreads)
      .set({ constraints: merged, updatedAt: new Date() })
      .where(eq(schema.chatThreads.id, params.threadId));
  } else {
    await db
      .update(schema.chatThreads)
      .set({ updatedAt: new Date() })
      .where(eq(schema.chatThreads.id, params.threadId));
  }

  return messageId;
}

/**
 * Returns the most recently tightened constraints for a user's active thread (optional helper).
 * When an explicit threadId is supplied via MCP header x-twiggy-thread-id, strictly loads that thread.
 */
export async function getThreadConstraintsIfOwned(
  userId: string,
  threadId?: string | null
): Promise<ThreadConstraints | null> {
  if (!threadId) return null;
  const db = getDb();
  const rows = await db
    .select({ constraints: schema.chatThreads.constraints })
    .from(schema.chatThreads)
    .where(and(eq(schema.chatThreads.id, threadId), eq(schema.chatThreads.userId, userId)))
    .limit(1);
  return rows[0]?.constraints ?? null;
}
