import { T, define, resource } from './common.js';

export const dnd = resource('dnd', [
  define('dnd_info', ['dnd', 'info'], {}, { user: T.STRING }),
  define('dnd_set_snooze', ['dnd', 'setSnooze'], { num_minutes: T.INT }, {}, {
    userToken: true,
    custom: ({ num_minutes }) => num_minutes > 0 ? null : 'num_minutes must be positive'
  })
]);
