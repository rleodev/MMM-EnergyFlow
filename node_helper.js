/*
 * MMM-EnergyFlow – Server-Teil (node_helper)
 * ------------------------------------------
 * Läuft auf dem Rechner des Spiegels (nicht im Browser). Aufgaben:
 *   - per Modbus TCP/RTU die Register der Anlage lesen (nur lesen, nie schreiben)
 *   - Rohwerte in Watt / Prozent / Wh umrechnen
 *   - Tageswerte der Zähler berechnen (Stand von 00:00 abziehen)
 *   - fertige Werte an MMM-EnergyFlow.js schicken
 *
 * Nachrichten:  ENERGYFLOW_CONFIG (vom Modul) -> startet die Abfrage
 *               ENERGYFLOW_DATA / ENERGYFLOW_ERROR (an das Modul)
 */
const NodeHelper = require("node_helper");
const Log = require("logger");
const fs = require("fs");
const path = require("path");
const presets = require("./presets");

// Unterstützte Datentypen. len = Anzahl der 16-Bit-Register, read = Dekodierung
// (Big Endian), invalid = Wert, den Geräte für "nicht verfügbar" melden.
const TYPES = {
  int16: { len: 1, read: (b) => b.readInt16BE(0), invalid: 0x7fff },
  uint16: { len: 1, read: (b) => b.readUInt16BE(0), invalid: 0xffff },
  int32: { len: 2, read: (b) => b.readInt32BE(0), invalid: 0x7fffffff },
  uint32: { len: 2, read: (b) => b.readUInt32BE(0), invalid: 0xffffffff },
  float32: { len: 2, read: (b) => b.readFloatBE(0) },
  float64: { len: 4, read: (b) => b.readDoubleBE(0) }
};

module.exports = NodeHelper.create({
  // Pro Modul-Instanz gibt es einen "Poller" (Verbindung + Timer + Einstellungen)
  start() {
    this.pollers = new Map();
  },

  stop() {
    this.pollers.forEach((p) => this.halt(p));
    this.pollers.clear();
  },

  // Das Modul schickt seine Config; daraus wird ein Poller gebaut und gestartet
  socketNotificationReceived(notification, payload) {
    if (notification !== "ENERGYFLOW_CONFIG") return;
    const { id, config } = payload;
    // Neuladen des Browsers: alten Abfrage-Zyklus beenden
    if (this.pollers.has(id)) this.halt(this.pollers.get(id));

    // Vorlage (presets.js) und eigene Config zusammenführen: die Config gewinnt
    const preset = presets[config.preset] || {};
    const poller = {
      id,
      demo: config.preset === "demo",
      interval: Math.max(1000, config.updateInterval || 5000),
      connection: {
        type: "tcp", port: 502, unitId: 1, timeout: 3000, connectDelay: 0,
        ...preset.connection,
        ...config.connection
      },
      registers: {
        ...preset.registers,
        ...config.registers,
        energy: { ...(preset.registers || {}).energy, ...(config.registers || {}).energy }
      },
      showStatus: Boolean(config.showStatus),
      showEnergy: Boolean(config.showEnergy),
      daily: config.energyMode === "daily",
      baseline: null,
      client: null,
      timer: null,
      stopped: false
    };
    // Tageswerte: Startwerte pro Anlage in einer Datei, damit ein Neustart sie nicht verliert
    const c = poller.connection;
    const key = `${c.host || c.path || "local"}_${c.unitId}`.replace(/[^\w.-]/g, "_");
    poller.baselineFile = poller.demo ? null : path.join(__dirname, "data", `baseline-${key}.json`);
    if (poller.daily) poller.baseline = this.loadBaseline(poller);
    this.pollers.set(id, poller);
    this.poll(poller);
  },

  // Abfrage dieses Pollers beenden
  halt(p) {
    p.stopped = true;
    clearTimeout(p.timer);
    this.disconnect(p);
  },

  // Verbindung schließen (beim nächsten Durchlauf wird neu verbunden)
  disconnect(p) {
    const client = p.client;
    p.client = null;
    if (client) {
      try { client.close(() => {}); } catch (e) { /* bereits geschlossen */ }
    }
  },

  // Verbindung herstellen, falls noch keine offen ist (TCP oder serielles RTU)
  async connect(p) {
    if (p.client && p.client.isOpen) return;
    this.disconnect(p);
    const ModbusRTU = require("modbus-serial");
    const c = p.connection;
    const client = new ModbusRTU();
    client.on("error", (e) => Log.warn(`[MMM-EnergyFlow] ${e.message}`));
    client.setTimeout(c.timeout);
    p.client = client;
    if (c.type === "rtu") {
      await client.connectRTUBuffered(c.path, {
        baudRate: c.baudRate || 9600,
        parity: c.parity || "none",
        dataBits: c.dataBits || 8,
        stopBits: c.stopBits || 1
      });
    } else {
      if (!c.host) throw new Error("connection.host fehlt");
      // Eigener Timeout: connectTCP wartet sonst sehr lange
      let t;
      await Promise.race([
        client.connectTCP(c.host, { port: c.port }),
        new Promise((_, reject) => {
          t = setTimeout(() => reject(new Error("Verbindungs-Timeout")), c.timeout);
        })
      ]).finally(() => clearTimeout(t));
    }
    if (c.connectDelay) await new Promise((res) => setTimeout(res, c.connectDelay));
  },

  // Liest ein Register oder addiert eine Liste von Registern (z. B. 3 Phasen).
  // Wert = Rohwert × scale + offset. "cache" verhindert, dass dieselbe
  // Adresse in einem Durchlauf mehrfach gelesen wird.
  async readValue(p, def, cache) {
    let sum = 0;
    for (const reg of [].concat(def)) {
      const type = TYPES[reg.type || "int16"];
      if (!type) throw new Error(`Unbekannter Datentyp: ${reg.type}`);
      const unit = reg.unitId ?? p.connection.unitId;
      const fc = reg.fc === "input" ? "readInputRegisters" : "readHoldingRegisters";
      const key = `${unit}:${fc}:${reg.address}:${type.len}`;
      if (!cache.has(key)) {
        p.client.setID(unit);
        const res = await p.client[fc](reg.address, type.len);
        cache.set(key, Buffer.from(res.buffer));
      }
      let buf = cache.get(key);
      if (type.len >= 2 && reg.wordOrder === "little") {
        const words = [];
        for (let i = 0; i < buf.length; i += 2) words.unshift(buf.subarray(i, i + 2));
        buf = Buffer.concat(words);
      }
      const raw = type.read(buf);
      if (raw === type.invalid || !Number.isFinite(raw)) {
        throw new Error(`Register ${reg.address} liefert keinen gültigen Wert`);
      }
      sum += raw * (reg.scale ?? 1) + (reg.offset ?? 0);
    }
    return sum;
  },

  // Ein kompletter Lesedurchlauf: Leistungen, Ladestand, optional Status + Zähler
  async readAll(p) {
    await this.connect(p);
    const cache = new Map(); // gleiche Register nur einmal lesen
    const out = {};
    for (const name of ["pv", "grid", "battery", "soc", "house"]) {
      const def = p.registers[name];
      if (def) out[name] = await this.readValue(p, def, cache);
    }
    if (out.grid === undefined) throw new Error("Register für 'grid' fehlt");
    out.pv = out.pv ?? 0;
    out.battery = out.battery ?? 0;
    // Ohne Haus-Register: aus der Leistungsbilanz berechnen
    out.house = out.house ?? out.pv + out.grid - out.battery;
    // Zusatzwerte sind optional: ein Fehler darf die Hauptanzeige nicht stoppen
    const extra = async (def) => {
      try { return await this.readValue(p, def, cache); } catch (e) {
        if (!p.client || !p.client.isOpen) throw e; // Verbindung weg: normal behandeln
        return null;
      }
    };
    if (p.showStatus && p.registers.status) out.status = await extra(p.registers.status);
    if (!p.showEnergy) return out;
    out.energy = {};
    for (const [key, def] of Object.entries(p.registers.energy || {})) {
      if (def) out.energy[key] = await extra(def);
    }
    return out;
  },

  // ---- Tageswerte --------------------------------------------------------
  // Heutiges Datum als Text, z. B. "2026-12-22" (lokale Zeit des Spiegels).
  // Ändert sich der Text, ist Mitternacht vorbei und die Zähler beginnen bei 0.
  dayKey() {
    const d = new Date(); // lokale Zeit des Spiegels
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  },

  // Gespeicherte Startwerte des Tages laden (Datei data/baseline-*.json)
  loadBaseline(p) {
    if (!p.baselineFile) return null;
    try {
      const b = JSON.parse(fs.readFileSync(p.baselineFile, "utf8"));
      return b && b.day && b.values ? b : null;
    } catch (e) {
      return null; // noch keine Datei
    }
  },

  // Startwerte speichern, damit ein Neustart sie nicht verliert
  saveBaseline(p) {
    if (!p.baselineFile) return;
    try {
      fs.mkdirSync(path.dirname(p.baselineFile), { recursive: true });
      fs.writeFileSync(p.baselineFile, JSON.stringify(p.baseline));
    } catch (e) {
      Log.warn(`[MMM-EnergyFlow] Tageswerte konnten nicht gespeichert werden: ${e.message}`);
    }
  },

  // Zählerstand minus Stand von 00:00 (bzw. dem ersten Wert des Tages)
  toDaily(p, energy) {
    const today = this.dayKey();
    let changed = false;
    if (!p.baseline || p.baseline.day !== today) {
      p.baseline = { day: today, values: {} };
      changed = true;
    }
    const values = p.baseline.values;
    const out = {};
    for (const [key, v] of Object.entries(energy)) {
      if (!Number.isFinite(v)) { out[key] = null; continue; }
      // neuer Zähler oder Zähler wurde zurückgesetzt: neu beginnen
      if (!(key in values) || v < values[key]) { values[key] = v; changed = true; }
      out[key] = v - values[key];
    }
    if (changed) this.saveBaseline(p);
    return out;
  },

  // Erfundene Werte für den Demo-Modus (preset: "demo")
  demoData() {
    const t = Date.now() / 1000;
    // Zähler laufen im Demo-Modus schnell (1 s ≈ 10 min), damit man die Tageswerte sieht
    const run = (Date.now() - (this.startedAt = this.startedAt || Date.now())) / 1000 / 6;
    const demoWh = (base, watt) => base + watt * run;
    const pv = Math.max(0, 2800 + 3000 * Math.sin(t / 40));
    const house = 900 + 600 * Math.sin(t / 17) ** 2;
    const surplus = pv - house;
    const battery = Math.max(-2500, Math.min(2500, surplus * 0.8));
    return {
      pv,
      house,
      battery,
      grid: battery - surplus,
      soc: 55 + 35 * Math.sin(t / 90),
      status: 0,
      energy: {
        batteryCharge: demoWh(8123456, 800), batteryDischarge: demoWh(7456789, 500),
        gridBuy: demoWh(4312000, 300), gridSell: demoWh(9876543, 1200),
        houseConsumption: demoWh(15234000, 1100), pvProduction: demoWh(21456000, 2800)
      }
    };
  },

  // Ein Abfragezyklus: lesen, Werte schicken, nach "updateInterval" wiederholen.
  // Bei Fehler wird die Meldung ans Modul geschickt und beim nächsten Mal
  // neu verbunden.
  async poll(p) {
    try {
      const data = p.demo ? this.demoData() : await this.readAll(p);
      if (p.stopped) return this.disconnect(p);
      // Nicht aktivierte Anzeigen werden gar nicht erst ans Modul geschickt
      if (!p.showStatus) delete data.status;
      if (!p.showEnergy) delete data.energy;
      else if (p.daily && data.energy) data.energy = this.toDaily(p, data.energy);
      this.sendSocketNotification("ENERGYFLOW_DATA", { id: p.id, data });
    } catch (e) {
      this.disconnect(p); // beim nächsten Zyklus neu verbinden
      if (p.stopped) return;
      const message = e.message || String(e);
      Log.error(`[MMM-EnergyFlow] ${message}`);
      this.sendSocketNotification("ENERGYFLOW_ERROR", { id: p.id, message });
    }
    p.timer = setTimeout(() => this.poll(p), p.interval);
  }
});
