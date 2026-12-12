import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'usergroups_list', path: ['usergroups', 'list'], args: {} },
  { action: 'usergroups_create', path: ['usergroups', 'create'], args: { name: 'eng' } },
  { action: 'usergroups_update', path: ['usergroups', 'update'], args: { usergroup: 'S1', name: 'eng2' } },
  { action: 'usergroups_members', path: ['usergroups', 'users', 'list'], args: { usergroup: 'S1' } }
];

for (const item of cases) registerCase(item);
