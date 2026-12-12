import { T, define, resource } from './common.js';

export const search = resource('search', [
  define('search_messages', ['search', 'messages'], { query: T.STRING }, {
    count: T.INT, page: T.INT, sort: T.STRING, sort_dir: T.STRING
  }, { userToken: true })
]);
