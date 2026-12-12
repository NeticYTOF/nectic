import { T, define, resource } from './common.js';

export const usergroups = resource('usergroups', [
  define('usergroups_list', ['usergroups', 'list'], {}, {
    include_count: T.BOOL, include_disabled: T.BOOL, include_users: T.BOOL
  }),
  define('usergroups_create', ['usergroups', 'create'], { name: T.STRING }, {
    handle: T.STRING, description: T.STRING, channels: T.STRING
  }),
  define('usergroups_update', ['usergroups', 'update'], { usergroup: T.STRING }, {
    name: T.STRING, handle: T.STRING, description: T.STRING, channels: T.STRING
  }),
  define('usergroups_members', ['usergroups', 'users', 'list'], { usergroup: T.STRING }, {
    include_disabled: T.BOOL
  })
]);
