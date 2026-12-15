'use strict';

async function showStatus() {
  const el = document.getElementById('status');
  try {
    const res = await fetch('/api/health');
    const h = await res.json();
    el.textContent = `Server ${h.name} ${h.version} online`;
  } catch {
    el.textContent = 'Server nicht erreichbar';
  }
}

showStatus();
