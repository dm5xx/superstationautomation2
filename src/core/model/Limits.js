'use strict';

/** Value limits of the data model. Device limits follow DeviceClass3 src/core/Limits.h (16 pins per bank). */
module.exports = Object.freeze({
  PINS_PER_BANK: 16,
  MAX_BANK_VALUE: 0xffff,
  /** Fields of the dc3 actions that switch one key, with their highest value (DeviceClass3 core/KeyLayout.h). */
  KEY_FIELDS: { pin: { pin: 15 }, button: { button: 15 }, code: { group: 3, code: 15 } },
  MAX_BANKS: 64,
  MAX_SIM_BANKS: 16, // station-sim limit for simulated devices
  SIM_HOST: '127.0.0.1', // simulated devices and radios run on this machine only // DC3_MAX_BANKS is a build option of the firmware; 64 covers every bank mask width it allows
  MAX_HOLD_MS: 60000,
  MAX_SETTLE_MS: 10000,
  MAX_QUIET_MS: 60000,
  MAX_DELAY_MS: 600000,
  MAX_TIMEOUT_MS: 3600000,
  MIN_INTERVAL_MS: 100,
  MAX_STEPS: 200,
  MAX_DECK_TEXT: 24, // characters of button.deck.text: a key of a StreamDeck shows no more
  MAX_BODY: 100000,
  MAX_HZ: 100000000,
  MIN_HEARTBEAT_MS: 1000,
  MAX_HEARTBEAT_MS: 60000,
  MAX_FAIL_LIMIT: 10,
  MAX_WEBHOOKS: 20,
  MAX_STATION_RULES: 20000, // characters of settings.stationRules (Markdown for the AI assistant)
  MAX_LOGGERS: 8,
  MAX_SCHEDULES: 100,
  MAX_SUN_OFFSET_MIN: 180,
  MAX_COUNTDOWNS: 20,
  MAX_COUNTDOWN_MIN: 1440,
  MAX_FLEX_RADIOS: 8, // user decision 2026-12-28; the number of listener rules has no limit
});
