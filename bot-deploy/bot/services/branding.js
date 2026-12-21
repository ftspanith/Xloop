'use strict';

const FOOTER = 'Powered by @Janigaduu';

function branded(text) {
  return `${text}\n\n${FOOTER}`;
}

module.exports = { FOOTER, branded };
