/**
 * Validates the seed conversations and checks that the schema rejects bad input.
 * Run: npm run check:data  (exits non-zero on failure, so it can run in CI)
 */
import { loadConversations } from "@/lib/conversations";
import { ConversationSchema } from "@/lib/schemas/conversation";

let failures = 0;

// 1. Seed data must validate.
const conversations = loadConversations();
console.log(`✓ Loaded and validated ${conversations.length} conversations`);
if (conversations.length !== 10) {
  console.error(`✗ Expected 10 conversations, got ${conversations.length}`);
  failures++;
}

// 2. Invalid inputs must be rejected.
const valid = conversations[0];

const invalidCases: Record<string, unknown> = {
  "invalid role": {
    ...valid,
    messages: [{ ...valid.messages[0], role: "supervisor" }],
  },
  "missing field (agentId)": {
    id: valid.id,
    channel: valid.channel,
    createdAt: valid.createdAt,
    messages: valid.messages,
  },
  "missing message field (content)": {
    ...valid,
    messages: [{ id: "msg_x", role: "customer", timestamp: valid.createdAt }],
  },
  "empty messages array": { ...valid, messages: [] },
  "non-UTC timestamp": { ...valid, createdAt: "2026-12-01T09:14:00+05:30" },
};

for (const [name, input] of Object.entries(invalidCases)) {
  const result = ConversationSchema.safeParse(input);
  if (result.success) {
    console.error(`✗ ${name}: was accepted but should be rejected`);
    failures++;
  } else {
    const issue = result.error.issues[0];
    console.log(`✓ ${name}: rejected at "${issue.path.join(".")}" (${issue.message})`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed");
