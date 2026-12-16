'use strict';

const MODES = {
  text: '文字',
  image: '图片'
};

function normalizeMode(mode) {
  return MODES[mode] ? mode : 'text';
}

function modeLabel(mode) {
  return MODES[mode] || MODES.text;
}

module.exports = { normalizeMode, modeLabel, MODES };
