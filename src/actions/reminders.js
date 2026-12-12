import { T, define, resource } from './common.js';

export const reminders = resource('reminders', [
  define('reminders_add', ['reminders', 'add'], {
    text: T.STRING, time: T.STRING
  }, { user: T.STRING, channel: T.STRING }),
  define('reminders_list', ['reminders', 'list']),
  define('reminders_delete', ['reminders', 'delete'], { reminder: T.STRING })
]);
