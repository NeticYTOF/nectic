import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'emoji_list', path: ['emoji', 'list'], args: {} },
  { action: 'reminders_add', path: ['reminders', 'add'], args: { text: 'do it', time: '123' } },
  { action: 'reminders_list', path: ['reminders', 'list'], args: {} },
  { action: 'reminders_delete', path: ['reminders', 'delete'], args: { reminder: 'R1' } },
  { action: 'dnd_info', path: ['dnd', 'info'], args: {} },
  { action: 'dnd_set_snooze', path: ['dnd', 'setSnooze'], args: { duration_minutes: 30 } },
  { action: 'team_info', path: ['team', 'info'], args: {} }
];

for (const item of cases) registerCase(item);
