export function createAckPresence({ client, targeted = false }) {
  return async function isAckPresent({ channelId, threadTs, messageTs }) {
    if (!messageTs) return false;
    const response = await client.conversations.replies({
      channel: channelId,
      ts: threadTs,
      ...(targeted ? { oldest: messageTs, latest: messageTs, inclusive: true, limit: 5 } : { limit: 200 })
    });
    const messages = response.messages || [];
    // Presence is the whole test. A later message in the thread does not make the
    // acknowledgement stale: a live conversation sends one while the answer is in
    // flight, and dropping the reply there loses real answers.
    return messages.some((message) => message.ts === messageTs);
  };
}
