'use strict';

/** Thrown when data does not pass validation; `issues` lists every problem as { path, message }. */
/** Something named in a request does not exist (the server answers 404). */
class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
  }
}

class ValidationError extends Error {
  constructor(issues) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

/**
 * Collects validation problems with their JSON path. The checks never fill in defaults: a missing required
 * value is reported, not replaced (plan rule "keine stillen Standardwerte").
 */
class Issues {
  constructor() {
    this.list = [];
  }

  add(path, message) {
    this.list.push({ path, message });
    return false;
  }

  get ok() {
    return this.list.length === 0;
  }

  throwIfAny() {
    if (!this.ok) throw new ValidationError(this.list);
  }

  object(v, path) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? true : this.add(path, 'must be an object');
  }

  array(v, path) {
    return Array.isArray(v) ? true : this.add(path, 'must be a list');
  }

  string(v, path, { max = 200, pattern = null, allowEmpty = false } = {}) {
    if (typeof v !== 'string') return this.add(path, 'is required (text)');
    if (!allowEmpty && v.trim() === '') return this.add(path, 'must not be empty');
    if (v.length > max) return this.add(path, `must be at most ${max} characters`);
    if (pattern && !pattern.test(v)) return this.add(path, 'has an invalid format');
    return true;
  }

  int(v, path, min, max) {
    if (!Number.isInteger(v)) return this.add(path, 'is required (whole number)');
    if (v < min || v > max) return this.add(path, `must be between ${min} and ${max}`);
    return true;
  }

  number(v, path) {
    return typeof v === 'number' && Number.isFinite(v) ? true : this.add(path, 'is required (number)');
  }

  bool(v, path) {
    return typeof v === 'boolean' ? true : this.add(path, 'is required (yes/no)');
  }

  oneOf(v, path, allowed) {
    return allowed.includes(v) ? true : this.add(path, `must be one of ${allowed.join(', ')}`);
  }

  url(v, path) {
    if (!this.string(v, path, { max: 2000 })) return false;
    try {
      const u = new URL(v);
      if (u.protocol === 'http:' || u.protocol === 'https:') return true;
    } catch { /* reported below */ }
    return this.add(path, 'must be an http:// or https:// URL');
  }

  regex(v, path) {
    if (!this.string(v, path, { max: 500 })) return false;
    try {
      new RegExp(v);
      return true;
    } catch (e) {
      return this.add(path, `is not a valid regular expression (${e.message})`);
    }
  }

  unique(items, key, path) {
    const seen = new Set();
    items.forEach((item, i) => {
      const v = item && item[key];
      if (typeof v !== 'string') return;
      if (seen.has(v)) this.add(`${path}[${i}].${key}`, `"${v}" is used twice`);
      seen.add(v);
    });
  }
}

module.exports = { Issues, ValidationError, NotFoundError };
