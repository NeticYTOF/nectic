import { T, define, resource } from './common.js';

export const dnd = resource('dnd', [
  define('dnd_info', ['dnd', 'info'], {}, { user: T.STRING }),
  define('dnd_set_snooze', ['dnd', 'setSnooze'], {}, {
    duration_minutes: T.INT, end_timestamp: T.INT
  }, {
    custom: (args) => (
      Object.prototype.hasOwnProperty.call(args, 'duration_minutes') ||
      Object.prototype.hasOwnProperty.call(args, 'end_timestamp')
    ) ? null : 'duration_minutes or end_timestamp is required'
  })
]);
