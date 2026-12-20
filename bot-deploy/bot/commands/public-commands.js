'use strict';

const PUBLIC_COMMANDS = Object.freeze([
  { command: 'start', description: 'Open the main menu' },
  { command: 'menu', description: 'Open the main menu' },
  { command: 'b', description: 'Submit a link' },
  { command: 'verify', description: 'Verify a generated download link' },
  { command: 'info', description: 'Preview link metadata & servers' },
  { command: 'q', description: 'View recent jobs' },
  { command: 'cancel', description: 'Cancel a queued job' },
  { command: 'h', description: 'Help' },
  { command: 'config', description: 'Notification settings' },
  { command: 'ls', description: 'Supported sites' },
  { command: 'ac', description: 'Admin contact' },
]);

module.exports = { PUBLIC_COMMANDS };
