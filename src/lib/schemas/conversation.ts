import { z } from "zod";

/**
 * Canonical (normalized) shape of a support conversation inside SupportLens.
 * Data from any source (seed JSON, helpdesk integrations, uploads) should be
 * converted into this shape and validated before the rest of the app sees it.
 *
 * Schemas are the single source of truth: TypeScript types are inferred below.
 */

/** Non-empty identifier. Format is source-specific, so we don't enforce UUIDs. */
const IdSchema = z.string().trim().min(1);

/** ISO 8601 timestamp in UTC, e.g. "2026-12-01T09:15:00Z". Offsets are rejected. */
const TimestampSchema = z.iso.datetime();

export const RoleSchema = z.enum(["customer", "agent"]);

export const ChannelSchema = z.enum(["chat", "email", "phone"]);

export const MessageSchema = z.object({
  id: IdSchema,
  role: RoleSchema,
  content: z.string().trim().min(1),
  timestamp: TimestampSchema,
});

export const ConversationSchema = z.object({
  id: IdSchema,
  agentId: IdSchema,
  channel: ChannelSchema,
  createdAt: TimestampSchema,
  messages: z.array(MessageSchema).min(1),
});

export type Role = z.infer<typeof RoleSchema>;
export type Channel = z.infer<typeof ChannelSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type Conversation = z.infer<typeof ConversationSchema>;
