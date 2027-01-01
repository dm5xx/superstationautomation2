'use strict';
// Windows app (phase 6): runs the SSA² server inside the Electron main process and shows its UI in a window.
// Data: <userData>/data. Address: Settings > Network (LAN checkbox, port; applied at the next start). Closing the
// window quits app and server (user decision 2026-12-15). Updates: electron-updater against the project's web
// folder (installer + latest.yml from `npm run publish:web`), asks before the restart; same switch as the update
// notice (config.settings.updateCheck).
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const titlebar = require('./titlebar');
const { createApp } = require('../src/app/App');
const { WEB_LATEST } = require('../src/core/UpdateChecker');
const { UdpDiscovery } = require('../src/adapters/UdpDiscovery');
const { rotateLog } = require('../src/adapters/TextLog');

const DAY_MS = 24 * 60 * 60 * 1000;
let ssa = null;
let win = null;
let baseUrl = null;
let stopped = false;
let installUpdate = null; // set once a downloaded update waits: a restart then installs it

function logger(file) {
  rotateLog(file); // once per start: ssa.log above 5 MB becomes ssa.log.1
  return (msg) => {
    const line = `${new Date().toISOString()} ${msg}\n`;
    process.stderr.write(line);
    fs.appendFile(file, line, () => {});
  };
}

/** Settings > Restart. A waiting update would be installed on quit, at the same time as the relaunch: install it instead. */
function restart() {
  if (installUpdate) { installUpdate(); return; }
  app.relaunch();
  app.quit(); // before-quit closes the server first
}

async function startServer(log) {
  const dataDir = path.join(app.getPath('userData'), 'data');
  ssa = await createApp({ dataDir, log, releaseUrl: WEB_LATEST, scanner: new UdpDiscovery(), install: 'app', restart });
  // the environment of a desktop session is not ours to read (a stray PORT would move the server): settings only
  try {
    return await ssa.start({});
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    // keep the app usable: a free local port, so the admin can pick another port in Settings > Network
    const port = await ssa.listen(0, '127.0.0.1');
    dialog.showMessageBoxSync({
      type: 'warning', title: 'SuperStationAutomation²',
      message: `The configured port is in use by another program. SSA² runs on port ${port} for this session, on this computer only.`,
      detail: 'Choose another port in Settings > Network and restart SSA².',
    });
    return { host: '127.0.0.1', port };
  }
}

/** Same origin as the local server (exact origin: "http://127.0.0.1:3000" must not match ":30001"). */
function ownOrigin(url) {
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Link rules of a window: target=_blank to our own pages (help from inside a dialog, user decision 2026-12-16)
 * opens a second app window (same session); other http(s) links (update notice, docs) open in the normal
 * browser; the window itself never navigates away from the server.
 */
function guard(contents) {
  const external = (url) => {
    if (/^https?:\/\//i.test(url) && !ownOrigin(url)) shell.openExternal(url);
  };
  contents.setWindowOpenHandler(({ url }) => {
    if (ownOrigin(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1000, height: 800, backgroundColor: '#10141a', autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
        },
      };
    }
    external(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (child) => guard(child.webContents));
  contents.on('will-navigate', (e, url) => {
    if (!ownOrigin(url)) { e.preventDefault(); external(url); }
  });
}

function openWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, title: 'SuperStationAutomation²', backgroundColor: '#10141a',
    icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'), ...titlebar.windowOptions(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  guard(win.webContents);
  titlebar.attach(win, { icon: path.join(__dirname, '..', 'build', 'icon.png'), menu: true });
  win.on('closed', () => { win = null; });
  win.loadURL(`${baseUrl}/`);
}

if (process.platform === 'win32') app.setAppUserModelId('io.github.dm5xx.superstationautomation2');  // taskbar shows the window icon

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'SSA²',
      submenu: [
        { label: 'Open in browser', click: () => shell.openExternal(`${baseUrl}/`) },
        { label: 'Open data folder', click: () => shell.openPath(app.getPath('userData')) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
  ]));
}

function startUpdater(log) {
  if (!app.isPackaged) return; // `npm run app` from the sources has no app-update.yml
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = { info: () => {}, warn: (m) => log(`updater: ${m}`), error: (m) => log(`updater: ${m}`), debug: () => {} };
  autoUpdater.crossOriginHeaders = () => []; // none of our headers go to the download host (newer electron-updater)
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  let asked = false;
  autoUpdater.on('error', (e) => log(`updater: ${e.message || e}`));
  autoUpdater.on('update-downloaded', async (info) => {
    installUpdate = () => autoUpdater.quitAndInstall();
    if (asked) return;
    asked = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Restart now', 'Later'], defaultId: 1, cancelId: 1, title: 'Update ready',
      message: `SuperStationAutomation² ${info.version} is ready to install.`,
      detail: 'Restarting stops running chains and disconnects all devices and radios. "Later" installs it when you quit SSA².',
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  const check = () => {
    const s = ssa && ssa.config && ssa.config.get().settings; // no config in recovery mode
    if (s && s.updateCheck) autoUpdater.checkForUpdates().catch((e) => log(`updater: ${e.message}`));
  };
  check();
  setInterval(check, DAY_MS).unref();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(async () => {
    const log = logger(path.join(app.getPath('userData'), 'ssa.log'));
    try {
      const { port } = await startServer(log);
      baseUrl = `http://127.0.0.1:${port}`;
      log(`${app.getName()} ${app.getVersion()} listening on port ${port}`);
    } catch (e) {
      dialog.showErrorBox('SuperStationAutomation² could not start', e.issues ? e.message : String(e.stack || e));
      stopped = true;
      app.quit();
      return;
    }
    buildMenu();
    openWindow();
    startUpdater(log);
  });

  app.on('window-all-closed', () => app.quit());

  // stop the server cleanly first (runs end, SSA² interlocks are removed from the radios), then really quit
  app.on('before-quit', (e) => {
    if (stopped || !ssa) return;
    e.preventDefault();
    stopped = true;
    const force = setTimeout(() => app.exit(0), 8000); // a stuck shutdown must not keep the app alive
    ssa.close().catch(() => {}).finally(() => { clearTimeout(force); app.quit(); });
  });
}
