import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'reactions_add', path: ['reactions', 'add'], args: { channel: 'C1', timestamp: '1.1', name: 'goog' } },
  { action: 'reactions_remove', path: ['reactions', 'remove'], args: { channel: 'C1', timestamp: '1.1', name: 'goog' } },
  { action: 'reactions_get', path: ['reactions', 'get'], args: { channel: 'C1', timestamp: '1.1' } }
];

for (const item of cases) registerCase(item);
