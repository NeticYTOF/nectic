import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'users_list', path: ['users', 'list'], args: {} },
  { action: 'users_info', path: ['users', 'info'], args: { user: 'U1' } },
  { action: 'users_profile_get', path: ['users', 'profile', 'get'], args: { user: 'U1' } },
  { action: 'users_profile_set', path: ['users', 'profile', 'set'], args: { user: 'U1', profile: { real_name: 'Netic' } } },
  { action: 'users_presence', path: ['users', 'getPresence'], args: { user: 'U1' } }
];

for (const item of cases) registerCase(item);
