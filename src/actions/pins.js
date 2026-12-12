import { T, define, resource } from './common.js';

export const pins = resource('pins', [
  define('pins_add', ['pins', 'add'], { channel: T.STRING, timestamp: T.STRING }),
  define('pins_remove', ['pins', 'remove'], { channel: T.STRING, timestamp: T.STRING }),
  define('pins_list', ['pins', 'list'], { channel: T.STRING })
]);
