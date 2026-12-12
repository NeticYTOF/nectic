import { define, resource } from './common.js';

export const emoji = resource('emoji', [
  define('emoji_list', ['emoji', 'list'])
]);
