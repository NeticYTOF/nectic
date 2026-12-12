import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'files_list', path: ['files', 'list'], args: {} },
  { action: 'files_info', path: ['files', 'info'], args: { file: 'F1' } },
  { action: 'files_delete', path: ['files', 'delete'], args: { file: 'F1' } },
  { action: 'files_comments_add', path: ['files', 'comments', 'add'], args: { file: 'F1', comment: 'nice' } },
  { action: 'files_comments_edit', path: ['files', 'comments', 'edit'], args: { file: 'F1', id: 'C1', comment: 'edit' } },
  { action: 'files_comments_delete', path: ['files', 'comments', 'delete'], args: { file: 'F1', id: 'C1' } }
];

for (const item of cases) registerCase(item);
