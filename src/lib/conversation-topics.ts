/**
 * Short, neutral topic names for the conversation list. UI only: never sent to the
 * evaluator, and deliberately free of any hint about how a conversation should score.
 */
export const CONVERSATION_TOPICS: Readonly<Record<string, string>> = {
  conv_001: "Cracked blender on arrival",
  conv_002: "Jacket return request",
  conv_003: "Charged twice for an order",
  conv_004: "Two subscription charges",
  conv_005: "Password reset email missing",
  conv_006: "Phone password reset",
  conv_007: "Close account and delete data",
  conv_008: "Late birthday gift",
  conv_009: "Delayed order before a trip",
  conv_010: "Cancel Premium subscription",
  conv_011: "Cancel Premium plan",
  conv_012: "Order running late",
  conv_013: "Return sealed headphones",
  conv_014: "Locked out without card",
  conv_015: "Possible duplicate charge",
  conv_016: "Cannot log in",
  conv_017: "Return a desk lamp",
  conv_018: "Close account by email",
};

export function conversationTopic(id: string, firstMessage: string): string {
  return CONVERSATION_TOPICS[id] ?? (firstMessage.length > 48 ? `${firstMessage.slice(0, 47)}…` : firstMessage);
}
