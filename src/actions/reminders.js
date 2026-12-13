import { T, define, resource } from './common.js';

export const reminders = resource('reminders', [
  define('reminders_add', ['reminders', 'add'], {
    text: T.STRING, time: T.STRING
  }, {}, { userToken: true }),
  define('reminders_list', ['reminders', 'list'], {}, {}, { userToken: true }),
  define('reminders_delete', ['reminders', 'delete'], { reminder: T.STRING }, {}, { userToken: true })
]);
