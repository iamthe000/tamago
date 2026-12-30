'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PIP_TOGGLE_SOURCE } = require('../pip');

test('PiPトグルのソースが構文的に正しい', () => {
  assert.doesNotThrow(() => new Function(`return ${PIP_TOGGLE_SOURCE}`));
  assert.match(PIP_TOGGLE_SOURCE, /requestPictureInPicture/);
  assert.match(PIP_TOGGLE_SOURCE, /exitPictureInPicture/);
});
