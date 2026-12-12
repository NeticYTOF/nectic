import { T, define, resource } from './common.js';

export const chat = resource('chat', [
  define('chat_post_message', ['chat', 'postMessage'], { channel: T.STRING, text: T.STRING }, {
    thread_ts: T.STRING, blocks: T.ARRAY, attachments: T.ARRAY, mrkdwn: T.BOOL
  }),
  define('chat_update_message', ['chat', 'update'], { channel: T.STRING, ts: T.STRING, text: T.STRING }, {
    blocks: T.ARRAY, attachments: T.ARRAY, parse: T.STRING
  }),
  define('chat_delete_message', ['chat', 'delete'], { channel: T.STRING, ts: T.STRING }),
  define('chat_schedule_message', ['chat', 'scheduleMessage'], {
    channel: T.STRING, text: T.STRING, post_at: T.INT
  }, { thread_ts: T.STRING, blocks: T.ARRAY, attachments: T.ARRAY }),
  define('chat_list_scheduled_messages', ['chat', 'scheduledMessages', 'list'], {}, {
    channel: T.STRING, cursor: T.STRING, latest: T.INT, limit: T.INT, oldest: T.INT, tz: T.STRING
  }),
  define('chat_delete_scheduled_message', ['chat', 'scheduledMessages', 'delete'], {
    scheduled_message_id: T.STRING
  }, { channel: T.STRING })
]);
