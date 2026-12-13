import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'chat_post_message', path: ['chat', 'postMessage'], args: { channel: 'C1', text: 'hi' } },
  { action: 'chat_update_message', path: ['chat', 'update'], args: { channel: 'C1', ts: '1.1', text: 'edit' } },
  { action: 'chat_delete_message', path: ['chat', 'delete'], args: { channel: 'C1', ts: '1.1' } },
  { action: 'chat_schedule_message', path: ['chat', 'scheduleMessage'], args: { channel: 'C1', text: 'later', post_at: 123 } },
  { action: 'chat_list_scheduled_messages', path: ['chat', 'scheduledMessages', 'list'], args: {} },
  { action: 'chat_delete_scheduled_message', path: ['chat', 'deleteScheduledMessage'], args: { scheduled_message_id: 'S1', channel: 'C1' } }
];

for (const item of cases) registerCase(item);
