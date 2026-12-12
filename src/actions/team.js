import { define, resource } from './common.js';

export const team = resource('team', [
  define('team_info', ['team', 'info'])
]);
