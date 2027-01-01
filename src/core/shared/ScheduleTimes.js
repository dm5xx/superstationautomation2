/* Shared by the server (require) and the browser UI (served as /shared/ScheduleTimes.js, sets window.ScheduleTimes): when a
 * schedule is due (user decisions 2027-01-01). Local time = the time zone of the computer this runs on, so due times are
 * computed on the server only; the browser uses the texts and the locator check. No I/O.
 * Schedule: {id, name, enabled, buttonId, kind 'weekly'|'once'|'sun', utc, time 'HH:MM', days [0 = Sunday .. 6],
 * date 'YYYY-MM-DD' (once), event 'rise'|'set' and offsetMin (sun)}. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.ScheduleTimes = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const DAY_MS = 86400000;
  const J2000 = Date.UTC(2000, 0, 1, 12);
  const RAD = Math.PI / 180;
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const LOCATOR = /^[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?$/;

  /** Middle of a Maidenhead locator (4 or 6 characters): {lat, lon} in degrees; null = no locator. */
  function position(locator) {
    if (!LOCATOR.test(locator || '')) return null;
    const c = (i, base) => locator.toUpperCase().charCodeAt(i) - base;
    let lon = c(0, 65) * 20 + c(2, 48) * 2 - 180;
    let lat = c(1, 65) * 10 + c(3, 48) - 90;
    if (locator.length === 6) {
      lon += (c(4, 65) + 0.5) / 12;
      lat += (c(5, 65) + 0.5) / 24;
    } else {
      lon += 1;
      lat += 0.5;
    }
    return { lat, lon };
  }

  /** Sunrise or sunset of the solar day `day` (days since 2000-01-01) in ms, good to about two minutes; null = none (polar day, night). */
  function sun(day, { lat, lon }, event) {
    const noon = day - lon / 360;
    const m = (357.5291 + 0.98560028 * noon) % 360;
    const center = 1.9148 * Math.sin(m * RAD) + 0.02 * Math.sin(2 * m * RAD) + 0.0003 * Math.sin(3 * m * RAD);
    const ecliptic = (m + center + 180 + 102.9372) % 360;
    const transit = noon + 0.0053 * Math.sin(m * RAD) - 0.0069 * Math.sin(2 * ecliptic * RAD);
    const sinDec = Math.sin(ecliptic * RAD) * Math.sin(23.4397 * RAD);
    const cosHour = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinDec) / (Math.cos(lat * RAD) * Math.cos(Math.asin(sinDec)));
    if (Math.abs(cosHour) > 1) return null;
    const half = Math.acos(cosHour) / RAD / 360;
    return Math.round(J2000 + (transit + (event === 'rise' ? -half : half)) * DAY_MS);
  }

  const weekday = (ms, utc) => (utc ? new Date(ms).getUTCDay() : new Date(ms).getDay());

  /** `time` on the calendar day `plus` days after the day of `ms`: [ms, weekday]. */
  function at(ms, plus, time, utc) {
    const [h, min] = time.split(':').map(Number);
    const d = new Date(ms);
    if (utc) {
      const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + plus, h, min);
      return [t, new Date(t).getUTCDay()];
    }
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus);
    return [new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus, h, min).getTime(), day.getDay()];
  }

  /** First time after `after` (ms) at which the schedule is due; null = never again. `locator` is needed for 'sun'. */
  function next(s, after, locator) {
    if (s.kind === 'once') {
      const [y, mo, d] = s.date.split('-').map(Number);
      const [h, min] = s.time.split(':').map(Number);
      const t = s.utc ? Date.UTC(y, mo - 1, d, h, min) : new Date(y, mo - 1, d, h, min).getTime();
      return t > after ? t : null;
    }
    if (s.kind === 'weekly') {
      for (let i = 0; i <= 8; i++) {
        const [t, day] = at(after, i, s.time, s.utc);
        if (t > after && s.days.includes(day)) return t;
      }
      return null;
    }
    const here = position(locator);
    if (!here) return null;
    const today = Math.floor((after - J2000) / DAY_MS);
    for (let i = -1; i <= 370; i++) {
      const t = sun(today + i, here, s.event);
      if (t === null) continue;
      const due = t + s.offsetMin * 60000;
      if (due > after && s.days.includes(weekday(due, s.utc))) return due;
    }
    return null;
  }

  const daysText = (days) => (days.length === 7 ? 'every day' : [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAYS[d]).join(', '));

  /** "18:00 UTC, every day", "15 min before sunset, Mon, Tue", "2027-10-24 00:00 UTC". */
  function text(s) {
    const zone = s.utc ? 'UTC' : 'local time';
    if (s.kind === 'once') return `${s.date} ${s.time} ${zone}, once`;
    if (s.kind === 'weekly') return `${s.time} ${zone}, ${daysText(s.days)}`;
    const o = s.offsetMin;
    return `${o ? `${Math.abs(o)} min ${o < 0 ? 'before' : 'after'} ` : 'at '}sun${s.event}, ${daysText(s.days)}`;
  }

  return { DAYS, LOCATOR, position, sun, next, text, J2000 };
}));
