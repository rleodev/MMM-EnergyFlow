/* global Module */

/*
 * MMM-EnergyFlow – Browser-Teil (Frontend)
 * ----------------------------------------
 * Zeichnet das Flussdiagramm (SVG) und zeigt die Werte an.
 * Mit der Anlage spricht er nicht selbst: Die Modbus-Abfrage übernimmt
 * node_helper.js auf dem Rechner des Spiegels und schickt die fertigen
 * Werte hierher (Nachricht "ENERGYFLOW_DATA").
 *
 * Aufbau dieser Datei:
 *   1. defaults       – alle Einstellungen mit Standardwerten
 *   2. Ablauf         – start(), socketNotificationReceived(), getDom()
 *   3. build()        – baut die Grafik einmalig auf
 *   4. Hilfsfunktionen – Zahlenformate, Berechnung der Energieflüsse
 *   5. render()       – schreibt die aktuellen Werte in die Grafik
 *
 * Farben und Schriftgrößen ändert man NICHT hier, sondern oben in
 * MMM-EnergyFlow.css (Abschnitt "EINSTELLUNGEN").
 */
Module.register("MMM-EnergyFlow", {

  // ------------------------------------------------------------------------
  // 1. Einstellungen
  //    Alles hier lässt sich in der config.js des Spiegels überschreiben.
  // ------------------------------------------------------------------------
  defaults: {
    preset: "demo",        // Registervorlage: "demo" | "fenecon" | "victron" | "huawei" | "custom"
    connection: {},        // Verbindung zur Anlage (host, port, unitId, ...), siehe README
    registers: {},         // eigene Register / Überschreibungen der Vorlage, siehe README
    updateInterval: 5000,  // Abfrage alle ... Millisekunden
    width: 360,            // Breite des Moduls in Pixeln (Grafik skaliert mit)
    threshold: 30,         // Watt: darunter gilt ein Fluss als null (keine Animation)
    maxPower: 8000,        // Watt: ab hier läuft die Animation am schnellsten
    locale: "de-DE",       // Zahlenformat (Komma/Punkt)
    animate: true,         // false = keine Animation (schont schwache Raspberry Pis)

    showStatus: false,     // true = Gesamtstatus der Anlage ("Anlage: OK") oben anzeigen
    showEnergy: false,     // true = Summen (Zählerwerte) an PV, Netz, Haus, Batterie anzeigen
    energyMode: "total",   // "total" = absolute Zählerstände, "daily" = Tageswerte seit 00:00

    // Namen unter bzw. über den Kreisen
    labels: { pv: "PV", grid: "Netz", house: "Haus", battery: "Batterie" }
  },

  // MagicMirror lädt diese Stylesheets mit dem Modul
  getStyles() {
    return ["MMM-EnergyFlow.css"];
  },

  // ------------------------------------------------------------------------
  // 2. Ablauf
  // ------------------------------------------------------------------------

  // Wird einmal beim Start des Moduls aufgerufen
  start() {
    this.root = null;      // Wurzelelement der Anzeige (wird in build() erzeugt)
    this.data_ = null;     // zuletzt empfangene Werte
    this.error = null;     // aktuelle Fehlermeldung (null = alles gut)
    this.lastUpdate = 0;   // Zeitpunkt der letzten Daten (für "Daten veraltet")

    // Config an den node_helper schicken; er beginnt dann mit der Abfrage
    this.sendSocketNotification("ENERGYFLOW_CONFIG", { id: this.identifier, config: this.config });

    // Wächter: kommen länger keine Daten, wird die Grafik abgedunkelt
    const limit = Math.max(30000, this.config.updateInterval * 3);
    setInterval(() => {
      if (this.lastUpdate && Date.now() - this.lastUpdate > limit) this.setStatus("Daten veraltet");
    }, 5000);
  },

  // Nachrichten vom node_helper
  socketNotificationReceived(notification, payload) {
    if (payload.id !== this.identifier) return; // gehört zu einer anderen Modul-Instanz
    if (notification === "ENERGYFLOW_DATA") {
      this.data_ = payload.data;
      this.lastUpdate = Date.now();
      this.error = null;
      this.render();
    } else if (notification === "ENERGYFLOW_ERROR") {
      this.setStatus(`Modbus: ${payload.message}`);
    }
  },

  // MagicMirror fragt hier das DOM ab. Es wird nur ein Mal gebaut und danach
  // wiederverwendet; sonst würden die Animationen bei jedem Update neu starten.
  getDom() {
    if (!this.root) this.build();
    this.render();
    return this.root;
  },

  // Kleine Hilfe zum Erzeugen von SVG-Elementen (tag, Attribute, Elternelement)
  svg(tag, attrs = {}, parent) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    if (parent) parent.appendChild(el);
    return el;
  },

  // ------------------------------------------------------------------------
  // 3. Aufbau der Grafik (einmalig)
  //    Das Aussehen (Farben, Größen) kommt aus der CSS-Datei; hier werden
  //    nur Elemente erzeugt und mit CSS-Klassen versehen.
  // ------------------------------------------------------------------------
  build() {
    this.root = document.createElement("div");
    this.root.className = "energyflow";
    this.root.style.width = `${this.config.width}px`;

    // ANLAGENSTATUS: Kapsel oberhalb der Grafik. Text und Farbe (Klasse
    // ef-state-0..3) werden in render() gesetzt. Größe/Farbe: CSS, --ef-plant-*
    this.plant = document.createElement("div");
    this.plant.className = "ef-plant";
    this.root.appendChild(this.plant);

    // Zeichenfläche. Die viewBox ist das interne Koordinatensystem (400 breit);
    // mit Summen wird sie oben und unten etwas höher, damit die Texte Platz haben.
    const svg = this.svg("svg", {
      viewBox: this.config.showEnergy ? "0 -24 400 490" : "0 0 400 420"
    }, this.root);

    // Die sechs möglichen Verbindungen als Kurven (SVG-Pfadangaben).
    // Namen: Quelle + Ziel, z. B. pvHouse = von PV zum Haus.
    const paths = {
      pvHouse: "M222 108 C222 175 245 198 310 198",
      pvGrid: "M178 108 C178 175 155 198 90 198",
      pvBattery: "M200 108 L200 312",
      gridHouse: "M90 210 L310 210",
      gridBattery: "M90 222 C155 222 178 245 178 312",
      batteryHouse: "M222 312 C222 245 245 222 310 222"
    };
    this.edges = {};
    Object.entries(paths).forEach(([name, d]) => {
      this.svg("path", { d, class: "ef-track" }, svg);              // graue Grundlinie
      this.edges[name] = this.svg("path", { d, class: "ef-flow" }, svg); // animierte Punkte
    });

    // Symbole in den Kreisen (als Pfade um den Mittelpunkt 0,0 gezeichnet)
    const icons = {
      pv: "M-13 -9H13L17 9H-17Z M-15 0H15 M-5 -9L-7 9 M5 -9L7 9",
      grid: "M-9 13L-3 -13H3L9 13 M-12 -6H12 M-10 1H10 M-7 8L5 1 M7 8L-5 1",
      house: "M-15 -1L0 -13L15 -1 M-11 -3V12H11V-3 M-4 12V3H4V12",
      battery: "M-9 -10H9V13H-9Z M-4 -10V-13H4V-10"
    };

    // Mittelpunkte der vier Kreise in der viewBox (x, y)
    const pos = { pv: [200, 62], grid: [44, 210], house: [356, 210], battery: [200, 358] };

    this.nodes = {};
    Object.entries(pos).forEach(([name, [x, y]]) => {
      // Gruppe pro Knoten; alles darin ist relativ zum Mittelpunkt (0,0)
      const g = this.svg("g", { class: `ef-node ef-${name}`, transform: `translate(${x} ${y})` }, svg);
      this.svg("circle", { r: 44, class: "ef-ring" }, g);
      const node = { g };

      // Batterie: zusätzlicher Bogen, der den Ladestand zeigt (Start oben = -90°)
      if (name === "battery") {
        node.soc = this.svg("circle", { r: 44, class: "ef-soc", transform: "rotate(-90)" }, g);
      }
      this.svg("path", { d: icons[name], class: "ef-icon", transform: "translate(0 -15)" }, g);

      // Hauptwert im Kreis (z. B. "5,2 kW") und kleiner Zusatztext darunter
      node.value = this.svg("text", { y: 17, class: "ef-value" }, g);
      node.sub = this.svg("text", { y: 32, class: "ef-sub" }, g);

      // Name des Knotens: bei PV über dem Kreis, sonst darunter
      const labelY = name === "pv" ? -51 : 60;
      this.svg("text", { y: labelY, class: "ef-label" }, g).textContent = this.config.labels[name];

      // SUMMEN (Zählerwerte, nur mit showEnergy): ein oder zwei Textzeilen pro
      // Knoten. Die Zahlen sind y-Positionen: PV oben (-66), sonst unter dem
      // Namen (76, 90). Größe/Farbe: CSS, --ef-energy-*
      const lines = !this.config.showEnergy ? []
        : name === "pv" ? [-66]
        : name === "battery" || name === "grid" ? [76, 90]
        : [76];
      node.energy = lines.map((y) => this.svg("text", { y, class: "ef-energy" }, g));

      this.nodes[name] = node;
    });

    // Beschriftung unter der Grafik: "Tageswerte seit 00:00" / "Gesamtzähler"
    // (nur sichtbar mit showEnergy). Größe/Farbe: CSS, --ef-caption-*
    this.caption = document.createElement("div");
    this.caption.className = "ef-caption";
    if (this.config.showEnergy) {
      this.caption.textContent = this.config.energyMode === "daily"
        ? "Tageswerte seit 00:00" : "Gesamtzähler";
    }
    this.root.appendChild(this.caption);

    // Meldungszeile für Fehler ("Modbus: ...", "Daten veraltet")
    this.status = document.createElement("div");
    this.status.className = "ef-status xsmall";
    this.root.appendChild(this.status);
  },

  // Zeigt eine Fehlermeldung an und dunkelt die Grafik ab
  setStatus(message) {
    this.error = message;
    this.render();
  },

  // ------------------------------------------------------------------------
  // 4. Hilfsfunktionen
  // ------------------------------------------------------------------------

  // Leistung in Watt -> "800 W" oder "1,6 kW"
  format(watt) {
    const w = Math.abs(watt);
    if (w < 1000) return `${Math.round(w)} W`;
    const kw = (w / 1000).toLocaleString(this.config.locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: w < 10000 ? 2 : 1
    });
    return `${kw} kW`;
  },

  // Energie in Wh -> "4,1 kWh" oder "4,31 MWh". Hier lässt sich das Format
  // der SUMMEN ändern (z. B. immer kWh anzeigen).
  formatEnergy(wh) {
    if (!Number.isFinite(wh)) return "–"; // Wert nicht lesbar
    const opt = { maximumFractionDigits: wh >= 1e7 ? 0 : 1 };
    return Math.abs(wh) >= 1e6
      ? `${(wh / 1e6).toLocaleString(this.config.locale, { maximumFractionDigits: 2 })} MWh`
      : `${(wh / 1000).toLocaleString(this.config.locale, opt)} kWh`;
  },

  // Aus den Messwerten (PV, Haus, Netz, Batterie) wird berechnet, wohin die
  // Energie fließt. Reihenfolge: PV versorgt zuerst das Haus, dann die
  // Batterie, den Rest speist sie ein. Fehlendes liefern Batterie und Netz.
  // Ergebnis: Leistung in Watt pro Verbindung.
  flows(d) {
    const pv = Math.max(0, d.pv);
    const house = Math.max(0, d.house);
    const imp = Math.max(0, d.grid);        // Netzbezug
    const exp = Math.max(0, -d.grid);       // Einspeisung
    const charge = Math.max(0, d.battery);  // Batterie lädt
    const discharge = Math.max(0, -d.battery); // Batterie entlädt

    const pvHouse = Math.min(pv, house);
    const pvBattery = Math.min(pv - pvHouse, charge);
    const pvGrid = Math.min(pv - pvHouse - pvBattery, exp);
    const batteryHouse = Math.min(discharge, house - pvHouse);
    const gridHouse = Math.min(imp, house - pvHouse - batteryHouse);
    const gridToBattery = Math.min(imp - gridHouse, charge - pvBattery);
    const batteryToGrid = Math.min(discharge - batteryHouse, exp - pvGrid);

    return {
      pvHouse, pvBattery, pvGrid, batteryHouse, gridHouse,
      // positiv: Netz -> Batterie, negativ: Batterie -> Netz
      gridBattery: gridToBattery >= batteryToGrid ? gridToBattery : -batteryToGrid
    };
  },

  // ------------------------------------------------------------------------
  // 5. Anzeige aktualisieren (bei jedem neuen Messwert)
  // ------------------------------------------------------------------------
  render() {
    if (!this.root) return;

    // Fehler: Grafik abdunkeln (CSS-Klasse ef-stale) und Meldung zeigen
    this.root.classList.toggle("ef-stale", Boolean(this.error));
    this.status.textContent = this.error || (this.data_ ? "" : "Warte auf Daten …");
    const d = this.data_;
    if (!d) return;
    const { threshold, maxPower, animate } = this.config;

    // --- Flusslinien: aktiv, Richtung, Tempo, Farbe ----------------------
    const flows = this.flows(d);
    // Die Farbe der Punkte richtet sich nach der Quelle der Energie
    const source = {
      pvHouse: "pv", pvGrid: "pv", pvBattery: "pv", gridHouse: "grid",
      batteryHouse: "battery", gridBattery: flows.gridBattery >= 0 ? "grid" : "battery"
    };
    Object.entries(flows).forEach(([name, watt]) => {
      const el = this.edges[name];
      const active = Math.abs(watt) > threshold;
      // Nur 5 Tempostufen (0-4), sonst würde die Animation bei jedem Update springen
      const level = Math.min(4, Math.floor((Math.abs(watt) / maxPower) * 5));
      el.setAttribute("class", [
        "ef-flow", `ef-src-${source[name]}`, `ef-speed-${level}`,
        active ? "ef-active" : "",       // sichtbar nur bei Fluss
        watt < 0 ? "ef-reverse" : "",    // Gegenrichtung
        animate ? "" : "ef-still"        // Animation abgeschaltet
      ].join(" ").trim());
    });

    // --- Werte in den Kreisen --------------------------------------------
    // set(): schreibt Hauptwert und Zusatztext; blendet den Knoten ab, wenn
    // praktisch keine Leistung fließt.
    const set = (name, value, sub, watt) => {
      const n = this.nodes[name];
      n.value.textContent = value;
      n.sub.textContent = sub;
      n.g.classList.toggle("ef-idle", Math.abs(watt) <= threshold);
    };
    // dir(): Zusatztext je nach Richtung (positiv / negativ / kaum Leistung)
    const dir = (watt, pos, neg) => (watt > threshold ? pos : watt < -threshold ? neg : "");
    set("pv", this.format(d.pv), "", d.pv);
    set("grid", this.format(d.grid), dir(d.grid, "Bezug", "Einspeisung"), d.grid);
    set("house", this.format(d.house), "", d.house);

    // --- SUMMEN (Zählerwerte) --------------------------------------------
    // Pro Knoten: [Text vor dem Wert, Schlüssel aus den Daten]. Die Texte
    // ("Bezug", "Erzeugung", ...) lassen sich hier ändern. Die Reihenfolge
    // entspricht den Zeilen aus build().
    const e = d.energy || {};
    const fill = (name, items) => items.forEach(([label, key], i) => {
      const t = this.nodes[name].energy[i];
      if (!t) return; // showEnergy ist aus: keine Zeilen vorhanden
      // Fehlt ein Zähler in den Daten, bleibt die Zeile leer
      t.textContent = key in e ? `${label} ${this.formatEnergy(e[key])}` : "";
    });
    fill("pv", [["Erzeugung", "pvProduction"]]);
    fill("grid", [["Bezug", "gridBuy"], ["Einspeisung", "gridSell"]]);
    fill("house", [["Verbrauch", "houseConsumption"]]);
    fill("battery", [["Beladung", "batteryCharge"], ["Entladung", "batteryDischarge"]]);

    // --- ANLAGENSTATUS ---------------------------------------------------
    // Zustandsnummer (Register 222) -> Text. Die Reihenfolge entspricht den
    // CSS-Klassen ef-state-0 bis ef-state-3. Texte hier änderbar, Farben im CSS.
    const states = ["OK", "Info", "Warnung", "Störung"];
    const known = Number.isInteger(d.status) && d.status >= 0 && d.status < 4;
    const showPlant = known && this.config.showStatus;
    this.plant.className = `ef-plant${showPlant ? ` ef-state-${d.status}` : ""}`;
    this.plant.textContent = showPlant ? `Anlage: ${states[d.status]}` : "";

    // --- Batterie: Ladestand ---------------------------------------------
    const soc = Number.isFinite(d.soc) ? Math.max(0, Math.min(100, d.soc)) : null;
    set("battery", this.format(d.battery), soc === null ? "" : `${Math.round(soc)} %`, d.battery);
    this.nodes.battery.g.classList.remove("ef-idle"); // Batterie bleibt immer voll sichtbar
    // Der Ladestand-Bogen ist ein Kreis, dessen Linie nur zum Teil gezeichnet
    // wird: Länge = Umfang × Ladestand
    const length = 2 * Math.PI * 44;
    this.nodes.battery.soc.style.strokeDasharray = `${(length * (soc ?? 0)) / 100} ${length}`;
    this.nodes.battery.soc.style.display = soc ? "" : "none";
  }
});
