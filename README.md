# MMM-EnergyFlow

MagicMirror²-Modul: Energiefluss zwischen PV, Netz, Haus und Batterie, gelesen per Modbus TCP oder RTU für Fencon Wechselrichter Home 6, 10 oder 15.  
Die App Modbus lesen ist bei den Fenecon Home-Systemen vorinstalliert.  
Das Modul liest nur, es schreibt nie in Register.  

## Screenshot
<img src="screenshot2.png" alt="MMM-EnergyFlow preview" width="500">

## Installation 

Das Repository in dein Verzeichnis klonen und installieren:

    cd ~/MagicMirror/modules
    git clone https://github.com/rleodev/MMM-EnergyFlow.git
    cd ~/MMM-EnergyFlow
    npm install --omit=dev

## 1. Erst im Demo-Modus testen (`config/config.js`)

    {
      module: "MMM-EnergyFlow",
      position: "bottom_center",
      config: { preset: "demo" }
    }

## 2. Anlage anbinden

### FENECON (FEMS)
Laut FENECON-Doku ist "Modbus/TCP Lesezugriff" ab Werk enthalten.  
IP-Adresse ist die des FEMS, nicht die des Wechselrichters.

    config: {
      preset: "fenecon",
      connection: { host: "192.168.1.40" }   // Port 502 und Unit-ID 1 sind voreingestellt
    }

Gelesen werden die Summenwerte: SoC 302, Netz 315, PV 327, Verbrauch 343, Batterie 415.
Status und Zähler sind standardmäßig aus und werden in der Config eingeschaltet:

    config: {
      preset: "fenecon",
      connection: { host: "192.168.1.40" },
      showStatus: true,          // Anlagenstatus oben
      showEnergy: true,          // Zähler an PV, Netz, Haus, Batterie
      energyMode: "daily"        // "total" = Gesamtzähler, "daily" = Tageswerte seit 00:00
    }

Zusätzlich gelesen werden Anlagenstatus 222 (oben) und die Zähler (float64, Wh) an den Knoten:  
Beladung 383 / Entladung 387 (Batterie),  
Bezug 359 / Einspeisung 363 (Netz),  
Verbrauch 379 (Haus),   
Erzeugung 375 (PV).   
Fehlt ein Zähler, bleibt seine Zeile leer.
Die Zähler lassen sich einzeln ändern oder abschalten, z. B. `registers: { energy: { gridSell: null } }`.
Meldet ein Register keinen gültigen Wert (z. B. Anlage ohne PV), mit
`registers: { pv: null }` abschalten.

### Victron (Cerbo GX / Venus)
Anmerkung: Aktuell nicht getestet !!  
Auf dem GX-Gerät "Modbus TCP" unter den Diensten aktivieren.

    config: {
      preset: "victron",
      connection: { host: "192.168.1.50" }   // Unit-ID 100 ist voreingestellt
    }

Hat die Anlage keine PV an einem der Eingänge und liefert das Register einen Fehler,
`registers.pv` selbst setzen (z. B. nur Register 850).

### Huawei SUN2000 + LUNA2000 + Smart Power Sensor
Anmerkung: Aktuell nicht getestet !!    
Modbus TCP im Wechselrichter bzw. Dongle freischalten (Installateur-Zugang).
Meist ist nur eine Verbindung gleichzeitig möglich.

    config: {
      preset: "huawei",
      updateInterval: 10000,
      connection: { host: "192.168.1.60" }   // ggf. unitId anpassen
    }

Ohne Batterie: `registers: { battery: null, soc: null }`

### Eigene Register (alle anderen Geräte)
Anmerkung: Aktuell nicht getestet !!    
Die Adressen unten sind Platzhalter. Die richtigen stehen im Modbus-Handbuch des Geräts.

    config: {
      preset: "custom",
      connection: { host: "192.168.1.70", port: 502, unitId: 1 },
      registers: {
        pv:      { address: 100, type: "uint32" },
        grid:    { address: 102, type: "int32", scale: -1 },
        battery: { address: 104, type: "int16", fc: "input" },
        soc:     { address: 105, type: "uint16", scale: 0.1 }
        // house weglassen: wird als pv + grid - battery berechnet
      }
    }

### Modbus RTU (RS485-USB-Adapter)
Anmerkung: Aktuell nicht getestet !!  

    connection: { type: "rtu", path: "/dev/ttyUSB0", baudRate: 9600, parity: "none", unitId: 1 }

## Registeroptionen

| Option | Bedeutung | Standard |
|---|---|---|
| `address` | Adresse, wie sie im Telegramm gesendet wird | |
| `type` | `int16`, `uint16`, `int32`, `uint32`, `float32`, `float64` | `int16` |
| `fc` | `holding` (FC3) oder `input` (FC4) | `holding` |
| `scale`, `offset` | Wert = roh × scale + offset (Leistung in W, SOC in %) | 1, 0 |
| `wordOrder` | `little`, falls 32-Bit-Werte unsinnig sind | `big` |
| `unitId` | abweichende Unit-ID für dieses Register | aus `connection` |

Eine Liste `[ {...}, {...} ]` wird addiert (Phasen, mehrere Wechselrichter).

## Vorzeichen
Netz: **+ Bezug**, − Einspeisung. Batterie: **+ Laden**, − Entladen.
Stimmt die Richtung nicht, `scale: -1` setzen.

## Tageswerte
Bei `energyMode: "daily"` wird vom Zählerstand der Stand von 00:00 abgezogen, also nur der heutige Wert gezeigt.
Um Mitternacht (Uhrzeit des Spiegels) beginnt jeder Zähler bei 0. Der Startwert wird beim ersten Lesen
des neuen Tages gespeichert (`data/baseline-*.json` im Modulordner), ein Neustart von MagicMirror
verliert ihn also nicht. War der Spiegel über Mitternacht aus, beginnt der Tageswert erst
mit der ersten Messung danach. Setzt ein Zähler sich zurück, beginnt er neu bei 0.

## Weitere Optionen
`showStatus` (false), `showEnergy` (false), `energyMode` ("total"),
`updateInterval` (ms, 5000), `width` (px, 360), `threshold` (W, 30), `maxPower` (W, 8000),
`animate` (true; auf schwachen Raspberry Pis ggf. false), `locale`, `labels`.

## Farben und Schriftgrößen ändern
Alle Farben und Größen stehen als Variablen oben in `MMM-EnergyFlow.css` (Abschnitt "EINSTELLUNGEN").
Am besten überschreibst du sie in `MagicMirror/css/custom.css`, dann überstehen sie ein Modul-Update:

    .energyflow {
      --ef-energy-color: #ffffff;   /* Summen (Zähler unter den Knoten) */
      --ef-energy-size: 13px;
      --ef-plant-size: 20px;        /* Anlagenstatus */
      --ef-state-ok: #00ff88;       /* Farbe bei Status "OK" */
    }

Größen mit `-size` innerhalb der Grafik (Summen, Werte, Namen) skalieren mit `width`
(tatsächliche Größe = Wert × width / 400). Der Anlagenstatus und die Zeile
"Tageswerte seit 00:00" sind normale Pixel. Sehr große Summen brauchen mehr `width`.

## Fehlersuche
- Meldungen erscheinen unter der Grafik und im MagicMirror-Log.
- `Illegal data address`: Adresse, Unit-ID oder `fc` falsch. Manche Handbücher zählen ab 1 (dann −1).
- Timeout: IP, Port, Firewall und ob schon ein anderer Client verbunden ist.
