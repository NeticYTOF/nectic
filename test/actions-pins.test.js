import { registerCase } from './helpers/actions.js';

const cases = [
  { action: 'pins_add', path: ['pins', 'add'], args: { channel: 'C1', timestamp: '1.1' } },
  { action: 'pins_remove', path: ['pins', 'remove'], args: { channel: 'C1', timestamp: '1.1' } },
  { action: 'pins_list', path: ['pins', 'list'], args: { channel: 'C1' } }
];

for (const item of cases) registerCase(item);
