const FOOTER = 'Powered by Janigadu';

function branded(text) {
  return `${text}\n\n${FOOTER}`;
}

module.exports = { FOOTER, branded };
