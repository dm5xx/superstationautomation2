# SuperStationAutomation² – Neuaufbau

## Context
Das alte SSA (github.com/dm5xx/SuperStationAutomation, lokal `PlatformIO/SuperStationAutomation/SuperStationAutomation-master`)
löst ein Bedienproblem: Eine Station besteht aus vielen Controllern (Antennen-, Filter-, BPF-, Endstufen-Umschalter).
Ein Band- oder Contestwechsel kostet viele einzelne Klicks auf vielen Geräten. SSA bündelt das:
- Ein Button fasst viele Befehle über viele Geräte zusammen, mit Delays zwischen den Schritten.
- Ganze Stationszustände werden gespeichert und wieder hergestellt (wpx2021, cqww2025cw ...).
- Die Buttons lassen sich auch von außen auslösen (StreamDeck, Node-RED).
Ziele: weniger Rüstzeit, weniger Komplexität, mehr Zuverlässigkeit.

Das alte System ist gewachsen und hat diese Probleme:
- Es gibt zwei Laufzeiten (Browser über CORS und Node) und PHP.
- Seiten werden per URL-Ersetzung zusammengebaut.
- Bearbeitet wird in einem JSON-Editor.
- Die Feuerlogik ist doppelt vorhanden und hat Bugs.
- Es gibt kein WS-Reconnect und keinen TX-Schutz.
- Alle Dateien werden ungeschützt ausgeliefert, das Passwort steht im Query-String.
- Es gibt keine Tests.

Neu (`superstationautomation2`, öffentliches Repo dm5xx/superstationautomation2):
- ein Node-Server als einzige Laufzeit, betrieben in Docker oder in einer Electron-App
- UI im caesar-Stil mit Formularen
- sicherer TX-Schutz (Hot-Switching zerstört Relais)
- FlexRadio-Automatik über Frequenzregeln

**Vor der Umsetzung:** Dem User wird der Zweck von SSA erklärt (siehe Abschlussnachricht), er bestätigt.

## Entscheidungen (Dialog 2026-12-15)
- Varianten:
  - Server in Docker.
  - Windows-App = Electron, die den Server mitbringt. LAN-Zugriff per Browser ist abschaltbar.
  - Kein PHP, keine Browser-only-Version. Der pkg-.exe-Build entfällt.
- Geräte:
  - qro.cz/DC3 (porcellus, caesar, WT32-ETH01), Port 59. Befehle per WS oder HTTP, Status/PTT immer per WS.
  - FlexRadio (TCP 4992).
  - Generischer HTTP(S)-GET-Schritt (nur URL).
  - Kein MQTT.
- Übernommen: Auslösen per URL/API, Station-Snapshots, Last-call-Log (dauerhaft, rotierend), ShiftHelper (im
  Schritt-Editor), Import der alten JSON-Dateien.
- Neu: Geräte automatisch finden, komplettes Backup/Restore, Bank-Ansicht pro Gerät, Online-Status, Ketten-Fortschritt.
- Eine Dashboard-Seite mit benannten, einklappbaren Gruppen.
- Schritt-Editor: geführt, dazu Freitext.
  - Geführt: Gerät -> Bank -> Pin an/aus oder Bankwert über Relais-Kacheln, Beschriftungen vom Gerät.
  - Freitext: z. B. `s/3/2/1`.
- Buttons:
  - caesar-Optik als Standard.
  - Akzentfarbe aus Palette oder frei wählbar, Grund- und Textfarbe einstellbar, Speicherung beim Button.
  - Der Text bleibt lesbar (automatischer Kontrast).
- Logo:
  - links das Standard-Bildzeichen (XX, roter Stern, Lorbeer aus dem caesar-SVG)
  - rechts „SuperStationAutomation²" in Grün, darunter eine weiße Linie, darunter „NG Automation" in Gold
- Login für alles. Rollen:
  - Admin: alles.
  - Bediener: Buttons auslösen, Bank-Ansicht schalten, Snapshots laden und speichern.
  - Für /execute gibt es zusätzlich ein API-Token.
- Lizenz: die alte SSA-Lizenz (license.txt) wird übernommen.
- Updates ohne GitHub Actions und ohne Kosten:
  - `npm run release` (lokal): Version + Tag, Electron-Installer (NSIS) per electron-builder als GitHub Release.
  - Electron: electron-updater prüft beim Start die öffentlichen Releases und fragt vor dem Neustart.
  - Docker: compose baut aus Git-URL + Tag. `./update.sh` holt den neuesten Tag, baut neu und startet neu.
  - Die UI meldet „Version x verfügbar" (GitHub-API ohne Token, 1x täglich).
- Weggelassen: aghelper.js, BatchStarter.exe, filedominator, pm2-Endpunkte, /creator.

## Chain-System (einfach, eindeutig, Entscheidungen 2026-12-15)
- Die Hauptkette läuft **streng der Reihe nach**, auch geräteübergreifend: Schritt ausführen, **danach** seine
  Verzögerung abwarten, dann der nächste Schritt. Der erste Schritt startet sofort.
- Schritttypen der Hauptkette:
  - DC3 schalten: geführt oder Freitext.
  - Flex-Befehl.
  - HTTP(S)-GET.
  - **Sub-Chain**.
- Sub-Chain = Folge von Prüfschritten, jeder mit eigener Verzögerung danach. Die Hauptkette geht erst weiter, wenn
  alle Prüfschritte nacheinander erfüllt sind und die Verzögerung der Sub-Chain abgelaufen ist.
- Prüfschritt:
  - Quelle: HTTP(S)-GET, HTTP-POST (Body + Header), Status eines DC3-Geräts (Bank/Pin aus dem Live-Status) oder
    Flex-Zustand (TX-Frequenz im Bereich, Mode, TX aus).
  - Bedingungen, mehrere mit UND verknüpft:
    - HTTP-Status (gleich oder 2xx)
    - JSON-Pfad mit = ≠ < > ≤ ≥ gegen eine Zahl oder einen Text
    - Text: enthält / gleich / Regex
  - Modus: einmal prüfen oder wiederholen alle X s bis erfüllt, jeweils mit Timeout.
  - **Fire-and-forget:** Aufruf absenden, nicht warten, gilt als erfüllt.
  - Option „im Test nicht aufrufen".
- Reaktion: erfüllt = weiter, sonst Abbruch. Keine Verzweigungen.
- Abbruch: nicht erfüllt, Timeout, Ziel nicht erreichbar oder Schaltbefehl fehlgeschlagen.
  - Die Kette stoppt sofort. Bereits geschaltete Relais bleiben.
  - Toast und Log nennen Schritt und Grund. Der Flex-Interlock wird wieder `ready`.
  - Danach läuft die optionale **Fehler-Kette** des Buttons (z. B. sicheren Zustand herstellen). Diese Kette darf
    selbst keine Fehler-Kette auslösen.
- Die TX-Queue und Pause aus den Sicherheitsregeln wirken auf DC3-Schritte. Die Wartezeit in der TX-Queue zählt nicht
  als Timeout eines Prüfschritts.
- **Testen** (Knopf im Editor und am Button) = Trockenlauf ohne Schalten:
  - prüft Gerät verbunden + Status, Bank/Pin vorhanden, URL erreichbar
  - wertet Prüfschritte einmal aus (außer „im Test nicht aufrufen")
  - ruft Fire-and-forget nie auf
  - Ergebnis: Ampelliste pro Schritt mit Antwortzeit
- Editor (idiotensicher):
  - Schritte als Karten mit Nummer und Klartext-Zusammenfassung („Bank 2 von Remotius: Pin 3 an, dann 200 ms
    warten"). Sortieren mit Hoch/Runter-Knöpfen.
  - Eine Sub-Chain ist eine eingerückte Karte mit eigener Schrittliste.
  - Beim Speichern wird validiert: Pflichtfelder, gültige Regex, gültiger JSON-Pfad, Bank/Pin innerhalb der
    Gerätegrenzen, Timeout > Intervall. Es gibt keine stillen Standardwerte.
- Laufanzeige: Die aktive Karte pulsiert, erledigte Karten sind grün, eine fehlgeschlagene ist rot mit Grund. Wartet
  eine Kette in der TX-Queue, wird das orange angezeigt.

## Simulator (eigenes Repo dm5xx/station-sim, public, GPL-2.0-only)
- Basis ist der vorhandene DC3-Mock `DeviceClass3/web-tests/mock/device.js` (Firmware-Texte aus DeviceApi.cpp und
  BankModel). Protokolltexte werden nur aus der DC3-Quelle übernommen, nichts wird erfunden.
- DC3 als Simulator mit echtem Netzwerk: WS `/xxws` mit Subprotokoll `cors`, `G`, `S/`, `s/`, `L/`, HTTP `Get/`,
  `Set..`, `set..`, Push `{"IsPTT":n,"B":b}`, Lockingstatus, Rejected.
- 6 Geräte in einem Prozess, je eigener lokaler Port, Konfiguration als JSON-Datei:
  - REMOTIUS: 5 Bänke, PTT
  - K9AY/7ANT: 1 Bank, PTT
  - RX10: 2 Bänke, PTT konfiguriert, aber nicht angeschlossen
  - WT32-ETH01: 2 Bänke, ohne PTT
  - OLI IP 16: 1 Bank, Gruppen
  - ein Gerät mit Lock/Interlock
- Flex-Simulator nach dem SmartSDR-Wiki (lokal unter `~/knowledge/sources/_ext/...`) und dem in bumblebee
  verifizierten Verhalten:
  - TCP 4992: `V`/`H`, `R<seq>|<hex>|`, `sub slice/radio`, slice-Status (`RF_frequency`, `tx`, `mode`), keepalive/ping
  - `interlock create/ready/not_ready/remove`: HF ist blockiert bei not_ready
  - Discovery per UDP
- Test-Webservice für Prüfschritte: frei einstellbare Antworten (Status, JSON, Text, Verzögerung, nicht erreichbar).
- Sim-Webseite im caesar-Stil:
  - pro Gerät Relais live, PTT-Taster, online/offline, Antwortverzögerung, Befehl ablehnen
  - Flex: Slices, TX-Frequenz, TX an/aus, Interlock-Zustand
- `npm run sim`. SSA² bindet den Simulator als devDependency `github:dm5xx/station-sim#<tag>` ein; die Tests starten
  ihn im Prozess.

## Sicherheitsregeln TX (muss, zentral im Core, testabgedeckt)
1. Die Prüfung läuft vor JEDEM einzelnen Schaltbefehl, nicht nur beim Start einer Kette. Jeder Schaltweg geht
   durch denselben `TxGuard`: Kette, Snapshot, Bank-Ansicht, /execute und Flex-Regel.
2. TX-Quelle pro Gerät:
   - keine
   - Controller-PTT (`{"IsPTT":1|0,"B":n}` per WS; DC3 PttMonitor.cpp, mit Halte-Logik)
   - Flex (automatisch: jedes Gerät in einer Regel-Kette des Flex)
   PTT kann fehlen (nicht konfiguriert oder nicht angeschlossen). Darum ist „keine" ein gültiger, bewusster Zustand.
3. Zustände pro Gerät:
   - `idle`
   - `tx`: das ganze Gerät ist gesperrt, egal welche Bank meldet.
   - `hold`: nach TX-Ende, Standard 1000 ms, einstellbar.
   - `unknown`: die Quelle ist eingestellt, aber nicht verbunden. Das Gerät wird wie bei TX blockiert. Der Admin
     oder Bediener kann nach einer Sicherheitsabfrage übersteuern (Eintrag im Log).
4. Blockierte Kette/Snapshot: Die Schritte kommen mit einer Warnung in die Queue und laufen, sobald `idle`.
   Bank-Klick bei TX: wird mit einem Hinweis abgelehnt.
5. Beginnt TX mitten in einer Kette, hält die Kette am nächsten Schritt auf ein TX-Gerät an (sie läuft sequenziell)
   und läuft bei Ruhe weiter.
6. Konflikte: Eine neue Kette bricht eine laufende Kette nur für die Geräte ab, die beide betreffen. Sonst laufen
   beide parallel.
7. Flex-Interlock:
   - SSA legt pro Flex `interlock create type=ANT name=SSA2 serial=<id>` an.
   - Vor dem ersten Schaltbefehl auf ein Gerät dieses Flex wird `interlock not_ready` gesetzt.
   - Nach dem letzten Befehl und der Einschwingzeit (Standard 200 ms) wird `ready` gesetzt.
   - Quelle: SmartSDR-Wiki TCPIP-interlock.md. ANT-Interlocks setzt nur das externe Gerät zurück.
   - Beim Beenden: `interlock remove`.

## Architektur (Dependency Inversion, Core ohne I/O)
```
public/ (UI)  <-REST /api + WS /live->  src/server  ->  src/app (Composition Root)
                                                     ->  src/core (Domäne, reine Logik, Clock-Interface)
                                                     <-  src/adapters (implementieren Core-Ports)
electron/ (main: startet src/app im Prozess, Fenster, Updater)   docker/ (Dockerfile, compose, update.sh)
```
- `src/core`:
  - Model und Validierung: Device, Button, Group, Step, Snapshot, FlexRule, User.
  - `CommandBuilder`: S/s für WS, Set/set für HTTP, aus dem alten cmddirector.js.
  - `ChainRunner` (ersetzt das alte `fire()`): streng sequenziell, mit Sub-Chain, Abbruch, Fehler-Kette, Pause und
    Trockenlauf.
  - Weitere Core-Klassen:
    - `ConditionEvaluator`: Status, JSON-Pfad, Text, Regex, UND.
    - `ChainValidator`.
    - `ExecutionEngine`: verwaltet laufende Ketten, die Konfliktregel und die TX-Queue.
  - `TxGuard`, `FrequencyRuleEngine` (TX-Slice, Eintritt, Ruhezeit Standard 500 ms), `SnapshotService`.
  - `LegacyImporter` (buttons/controllers/Snapshot-Format alt), `Migrations` (schemaVersion).
  - Ports: `IDeviceConnection`, `IRadio`, `IStore`, `IClock`, `IDiscovery`.
- `src/adapters`:
  - `Dc3Device`: WS mit Reconnect und Backoff, `G` beim Verbinden; Befehle per WS oder HTTP; HTTP-`Get/`-Polling
    als Fallback. Antworten werden per Inhalt erkannt, nicht als „erste Nachricht".
  - `FlexRadio`: TCP, `sub slice all`, `sub radio all`, keepalive/ping, Interlock.
  - `HttpGetStep`.
  - `Discovery`: DC3-UDP-Beacon 3334, mDNS, Flex-Discovery UDP 4992.
  - `JsonFileStore`: Temp-Datei + rename.
  - Vorher per Context7 bzw. den KB-Quellen prüfen: Protokolle in `~/knowledge/proto/*`.
- `src/server`:
  - Node-http mit kleinem Router, `ws` für /live.
  - Auth: Passwort-Hash per `crypto.scrypt`, Session-Cookie HttpOnly/SameSite, Rollen-Middleware.
  - `/execute?command=<Titel|id>` mit Token.
  - Statisch wird nur `public/` ausgeliefert.
- Daten (Datenverzeichnis):
  - Docker: `/data` (Volume). Electron: `userData`. Sonst: `SSA_DATA_DIR`.
  - Dateien: `config.json` (Geräte, Gruppen, Buttons, Flex + Regeln, UI-Farben), `snapshots/*.json`, `users.json`,
    `log/*.jsonl` (rotierend).
- UI (`public/`): Struktur und CSS aus `DeviceClass3/web/index.html` übernommen (Variablen, `.key`, `.mbtn`,
  `.card`, `.form`, Toasts, Dialoge, pend/shake).
  - Tabs: Dashboard | Geräte (Bank-Ansicht) | Snapshots | Flex | Einstellungen (Buttons, Geräte, Benutzer, Import,
    Backup, Update) | Log.
  - Header: Logo, Online-Badges, TX-Punkte, Queue-Anzeige.
- Electron:
  - `electron/main.js` startet den Server auf 127.0.0.1 bzw. 0.0.0.0, wenn LAN an ist.
  - BrowserWindow, electron-builder (NSIS), electron-updater.
- Docker:
  - `node:22-alpine`, compose mit `build: https://github.com/dm5xx/superstationautomation2.git#${SSA_VERSION}`.
  - Volume `/data`. `network_mode: host` für die UDP-Discovery und mDNS.

## Phasen (je Phase: Tests grün, gen_context, architecture.md/workflows.md)
0. **station-sim** (eigenes Repo): DC3 x6, Flex, Test-Webservice, Sim-Webseite, eigene Tests; Tag v0.1.0.
1. **Fundament:**
   - Datenmodell und Validierung, JsonFileStore, Migrationen, Auth/Rollen, Router.
   - caesar-Shell mit Logo und Tabs, Login-Seite.
   - pkg-Build entfernen. Lizenz und README.
2. **DC3 + Ausführung:**
   - Dc3Device, TxGuard, ExecutionEngine, ChainPlanner, CommandBuilder.
   - Dashboard mit Gruppen und Buttons (Farben), Button- und Schritt-Editor (geführt, ShiftHelper, Freitext).
   - Live-Fortschritt, Queue/Warnungen, Log.
3. **Bank-Ansicht, Snapshots, Override-Dialog.** (Legacy-Import entfällt: User-Entscheidung 2026-12-15, progress.md.)
4. **FlexRadio:** Status im Header, Flex-Schritt, Frequenzregeln, Interlock.
5. **Discovery, Backup/Restore, /execute + Token-Verwaltung, Update-Hinweis.**
6. **Auslieferung:**
   - Electron-App und Updater, Docker + update.sh, `npm run release`.
   - Doku (Installation Docker/Windows, StreamDeck-URL).
7. **Wissen:** Die SmartSDR-ANT-Interlock-Fakten und den DC3-PTT-Push (`IsPTT`) in `~/knowledge` eintragen
   (proto/flexradio-smartsdr-api.md, proto/qro-cz-devices.md), committen und pushen.

## Verifikation
- `npm test` (node:test, Fake-Clock):
  - CommandBuilder, ChainPlanner (Bug-Fälle des alten fire()), Importer, Migrationen, Auth/Rollen, Frequenzregeln
    (Ruhezeit, kein erneutes Feuern).
  - **Chain-Tests:** Reihenfolge und Verzögerung danach, Sub-Chain wartet auf alle Schritte, Retry bis Timeout,
    nicht erreichbar -> Abbruch + Fehler-Kette, Fire-and-forget, Bedingungen (Status, JSON-Pfad, Regex, UND),
    Trockenlauf schaltet nichts.
  - **Sicherheitstests TxGuard/Engine:** kein Schaltbefehl erreicht den Mock bei tx, hold oder unknown; Pause mitten
    in einer Kette; Queue läuft nach hold; `not_ready` vor dem ersten und `ready` nach dem letzten Befehl plus
    Einschwingzeit; Override wird geloggt.
- Contract-Mocks:
  - DC3-WS/HTTP-Mock mit den Texten aus DeviceClass3 (`S/`, `s/`, `G`, `Get/`, `Set`, `IsPTT`, Lockingstatus).
  - Flex-TCP-Mock (V/H, R-Antworten, slice-, interlock- und radio-Status).
  - Siehe `~/knowledge/testing/esp32-web-ui-test-stack.md`.
- `npm run test:ui` (Playwright): Login/Rollen, Button anlegen/färben/auslösen, TX-Warnung und Queue, Bank-Ansicht,
  Snapshot speichern/laden, Import.
- Manuell:
  - `docker compose up` gegen echte Geräte bzw. caesar `_sim`.
  - Electron-Installer installieren, Update von Version n auf n+1 über ein Test-Release.
  - Am echten Flex: Bandwechsel löst die Regel aus; während des Schaltens kein HF (Interlock).

## Extension 2026-12-15: phases 8-15 (user answers Q1-Q18 in progress.md "Requirements round 2")
Rules for every phase: all texts English; tests green incl. coverage gate (from phase 8); gen_context;
architecture.md/workflows.md; manual chapter + screenshots for changed UI (from phase 8, regenerated in phase 14);
commit + push at phase end. No GitHub Actions.

8. **Rules, built-in simulator, demo config**
   - ~/knowledge/practices/node-web-app.md (English, tests + coverage, manual duty, review); SSA2 CLAUDE.md points to it.
   - Simulator in the product (DC3 x n + Flex, from station-sim code; also in installer and Docker image), devices
     marked "simulated"; first start (after admin setup) asks "Start with demo setup?" -> demo config on the simulator.
   - Coverage gate (node --test --experimental-test-coverage): src/core 90/85, adapters+server 80 lines.
9. **Heartbeat, HTTP fallback, offline handling, notifications**
   - Per device heartbeatMs + failLimit (default 5000 / 3, schema migration): G over open WS, RTT = latency;
     offline = failLimit misses over WS and HTTP Get/. Reconnect at once, then backoff.
   - transport ws: commands via HTTP while WS is down ("via HTTP fallback" in log + UI).
   - Offline: log, UI warning; per device optional offlineChain (after offlineAfterMs, once per outage, debounced)
     and onlineChain; normal TX rules.
   - Webhook notifications (URLs, events: offline/online, run failed/aborted, override, restore).
10. **Export/import/reset/clone, update safety, audit log**
    - Export/import: one chain, chain setup (buttons+groups), devices+network, snapshots as files; import with
      mapping dialog for unknown device/radio ids (bank count checked), same-named buttons rename/replace.
    - Reset per area (chains, devices+network) and factory reset: mandatory backup data/backups first; factory reset
      empties everything -> setup wizard.
    - Clone: Push to / Pull from another instance (URL + admin token), preview, restore, network not copied.
    - Update safety: backup data/backups/pre-update-<old>-<new>.json before every migration (keep 5); failed
      migration -> start aborted, old data untouched, restore offered; downgrade refused + matching backup offered;
      test migrates a fixture of every old schema version. Docker: update notice shows ./update.sh command.
    - Config audit log (who changed what: config, users, tokens, restores).
11. **Status API, trigger extension, emergency stop, topology view**
    - GET /api/status open in the LAN (read only, no secrets): devices, Flex, runs, uptime, version, counters.
    - /execute also: load snapshot, Flex rules on/off, single relay/bank (TX rules apply); emergency stop
      (UI button + /execute) = cancel all runs with rollback.
    - Snapshot load preview with differences; missing/offline device refused unless "reachable devices only".
    - Overview tab = topology graphic (SSA2 centre, lines per device/Flex, color = status, label = latency,
      positions movable and stored), PTT + source (DC3, Flex; Remotius/Bumblebxx later), last/active runs.
12. **Wizards + help**: guided wizards (device, Flex radio, chain, sub-chain checks, token, snapshot, first start and
    wherever useful) with English explanations and prefilled examples/templates (no AI); "?" help icon (cut-out
    question mark in a filled circle, neutral grey, colored on hover) with detailed help texts everywhere.
13. **DC3 API versioning** (DeviceClass3 repo): ApiVersion in Get/, CHANGELOG_API.md, contract fixtures JSON;
    SSA2 test compares its mocks/simulator with the fixtures; runtime warning on an unknown major version.
14. **Living manual**: docs/manual/*.md (English, simple enough for a 12-year-old), Help tab in the app,
    `npm run manual` = Playwright screenshots against the simulator; test flags missing chapters/screenshots.
15. **Full review + fixes**: bugs/edge cases, SOLID, races (reconnect, fallback, parallel triggers, snapshots), smells,
    rule compliance, test quality (right tests, enough tests); report to the user, fix everything found.

