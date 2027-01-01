'use strict';
// name -> {steps, before?, ready?, after?, tab?, runs?, empty?}. steps: [German, English, action]. One film explains one
// thing in simple words (readers from 10 years on); the first line says what you learn, the last one what it is good for.
module.exports = { ...require('./start'), ...require('./buttons'), ...require('./devices'), ...require('./listener'), ...require('./system') };
