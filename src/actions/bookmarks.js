import { T, define, resource } from './common.js';

export const bookmarks = resource('bookmarks', [
  define('bookmarks_list', ['bookmarks', 'list'], { channel_id: T.STRING }),
  define('bookmarks_add', ['bookmarks', 'add'], {
    channel_id: T.STRING, title: T.STRING, link: T.STRING
  }, { emoji: T.STRING, description: T.STRING }),
  define('bookmarks_remove', ['bookmarks', 'remove'], {
    channel_id: T.STRING, bookmark_id: T.STRING
  })
]);
