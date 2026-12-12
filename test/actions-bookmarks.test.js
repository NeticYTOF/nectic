import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'bookmarks_list', path: ['bookmarks', 'list'], args: { channel_id: 'C1' } },
  { action: 'bookmarks_add', path: ['bookmarks', 'add'], args: { channel_id: 'C1', title: 'docs', link: 'https://example.test' } },
  { action: 'bookmarks_remove', path: ['bookmarks', 'remove'], args: { channel_id: 'C1', bookmark_id: 'B1' } }
];

for (const item of cases) registerCase(item);
