import { T, define, resource } from './common.js';

export const files = resource('files', [
  define('files_list', ['files', 'list'], {}, {
    channel: T.STRING, user: T.STRING, ts_from: T.STRING, ts_to: T.STRING,
    types: T.STRING, filter: T.STRING, count: T.INT, page: T.INT,
    show_files_hidden_by_limit: T.BOOL
  }),
  define('files_info', ['files', 'info'], { file: T.STRING }, {
    count: T.INT, page: T.INT, cursor: T.STRING, limit: T.INT
  }),
  define('files_delete', ['files', 'delete'], { file: T.STRING }),
  define('files_comments_add', ['files', 'comments', 'add'], {
    file: T.STRING, comment: T.STRING
  }),
  define('files_comments_edit', ['files', 'comments', 'edit'], {
    file: T.STRING, id: T.STRING, comment: T.STRING
  }),
  define('files_comments_delete', ['files', 'comments', 'delete'], {
    file: T.STRING, id: T.STRING
  })
]);
