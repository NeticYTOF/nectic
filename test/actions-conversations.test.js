import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'conversations_list', path: ['conversations', 'list'], args: { types: 'public_channel', limit: 2 } },
  { action: 'conversations_history', path: ['conversations', 'history'], args: { channel: 'C1', limit: 5 } },
  { action: 'conversations_replies', path: ['conversations', 'replies'], args: { channel: 'C1', ts: '1.1' } },
  { action: 'conversations_members', path: ['conversations', 'members'], args: { channel: 'C1' } },
  { action: 'conversations_info', path: ['conversations', 'info'], args: { channel: 'C1' } },
  { action: 'conversations_join', path: ['conversations', 'join'], args: { channel: 'C1' } },
  { action: 'conversations_leave', path: ['conversations', 'leave'], args: { channel: 'C1' } },
  { action: 'conversations_invite', path: ['conversations', 'invite'], args: { channel: 'C1', users: 'U1,U2' } },
  { action: 'conversations_rename', path: ['conversations', 'rename'], args: { channel: 'C1', name: 'new-name' } },
  { action: 'conversations_set_topic', path: ['conversations', 'setTopic'], args: { channel: 'C1', topic: 'topic' } },
  { action: 'conversations_set_purpose', path: ['conversations', 'setPurpose'], args: { channel: 'C1', purpose: 'purpose' } },
  { action: 'conversations_archive', path: ['conversations', 'archive'], args: { channel: 'C1' } },
  { action: 'conversations_open', path: ['conversations', 'open'], args: { users: 'U1,U2' } }
];

for (const item of cases) registerCase(item);
