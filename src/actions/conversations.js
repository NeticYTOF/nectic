import { T, define, resource } from './common.js';

export const conversations = resource('conversations', [
  define('conversations_list', ['conversations', 'list'], {}, {
    limit: T.INT, cursor: T.STRING, types: T.STRING, exclude_archived: T.BOOL
  }),
  // Known gap: channels are ids only; there is no name lookup. See docs/known-gaps.md.
  define('conversations_history', ['conversations', 'history'], { channel: T.STRING }, {
    limit: T.INT, oldest: T.STRING, latest: T.STRING, cursor: T.STRING, inclusive: T.BOOL
  }),
  define('conversations_replies', ['conversations', 'replies'], { channel: T.STRING, ts: T.STRING }, {
    limit: T.INT, oldest: T.STRING, latest: T.STRING, cursor: T.STRING, inclusive: T.BOOL
  }),
  define('conversations_members', ['conversations', 'members'], { channel: T.STRING }, {
    limit: T.INT, cursor: T.STRING
  }),
  define('conversations_info', ['conversations', 'info'], { channel: T.STRING }, {
    include_locale: T.BOOL
  }),
  define('conversations_join', ['conversations', 'join'], { channel: T.STRING }),
  define('conversations_leave', ['conversations', 'leave'], { channel: T.STRING }),
  define('conversations_invite', ['conversations', 'invite'], { channel: T.STRING, users: T.STRING }),
  define('conversations_rename', ['conversations', 'rename'], { channel: T.STRING, name: T.STRING }),
  define('conversations_set_topic', ['conversations', 'setTopic'], { channel: T.STRING, topic: T.STRING }),
  define('conversations_set_purpose', ['conversations', 'setPurpose'], { channel: T.STRING, purpose: T.STRING }),
  define('conversations_archive', ['conversations', 'archive'], { channel: T.STRING }),
  define('conversations_open', ['conversations', 'open'], { users: T.STRING })
]);
