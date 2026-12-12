import { T, define, resource } from './common.js';

export const reactions = resource('reactions', [
  define('reactions_add', ['reactions', 'add'], {
    channel: T.STRING, timestamp: T.STRING, name: T.STRING
  }),
  define('reactions_remove', ['reactions', 'remove'], {
    channel: T.STRING, timestamp: T.STRING, name: T.STRING
  }),
  define('reactions_get', ['reactions', 'get'], {
    channel: T.STRING, timestamp: T.STRING
  }, { full: T.BOOL })
]);
