import { T, define, resource } from './common.js';

export const users = resource('users', [
  define('users_list', ['users', 'list'], {}, {
    limit: T.INT, cursor: T.STRING, include_locale: T.BOOL
  }),
  define('users_info', ['users', 'info'], { user: T.STRING }, {
    include_locale: T.BOOL
  }),
  define('users_profile_get', ['users', 'profile', 'get'], { user: T.STRING }, {
    include_labels: T.BOOL
  }),
  define('users_profile_set', ['users', 'profile', 'set'], {
    user: T.STRING, profile: T.OBJECT
  }, { name: T.STRING, value: T.STRING }, { userToken: true }),
  define('users_presence', ['users', 'getPresence'], {}, { user: T.STRING })
]);
