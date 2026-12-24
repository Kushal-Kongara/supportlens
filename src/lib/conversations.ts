import { z } from "zod";
import seedData from "@/data/conversations.json";
import { ConversationSchema, type Conversation } from "@/lib/schemas/conversation";

/**
 * Validate unknown input as a list of conversations.
 * Throws an Error listing every invalid field (with its path) if validation fails.
 */
export function parseConversations(data: unknown): Conversation[] {
  const result = z.array(ConversationSchema).safeParse(data);
  if (!result.success) {
    throw new Error(`Invalid conversation data:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Load and validate the bundled synthetic conversations. */
export function loadConversations(): Conversation[] {
  return parseConversations(seedData);
}
