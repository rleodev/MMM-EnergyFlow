/*
 * Registervorlagen. Interne Vorzeichen:
 *   grid    + = Netzbezug,   - = Einspeisung
 *   battery + = Laden,       - = Entladen
 *   pv, house >= 0, soc in %
 * Ein Wert kann ein Register oder eine Liste sein (Liste wird addiert).
 */
// Kurzschreibweise für ein Register: r(Adresse, Datentyp, { scale, offset, ... })
// Optionen siehe README ("Registeroptionen"). scale: -1 dreht das Vorzeichen.
const r = (address, type, extra = {}) => ({ address, type, ...extra });

module.exports = {
  // Victron GX (Cerbo, Venus) - com.victronenergy.system
  victron: {
    connection: { unitId: 100 },
    registers: {
      grid: [r(820, "int16"), r(821, "int16"), r(822, "int16")],
      house: [r(817, "uint16"), r(818, "uint16"), r(819, "uint16")],
      battery: r(842, "int16"),
      soc: r(843, "uint16"),
      pv: [
        r(850, "uint16"), // DC-gekoppelt (MPPT)
        r(808, "uint16"), r(809, "uint16"), r(810, "uint16"), // AC am Ausgang
        r(811, "uint16"), r(812, "uint16"), r(813, "uint16") // AC am Eingang
      ]
    }
  },

  // FENECON FEMS / OpenEMS - Summenkanäle der Komponente _sum
  fenecon: {
    connection: { unitId: 1 },
    registers: {
      status: r(222, "uint16"), // Anlagenstatus: 0 Ok, 1 Info, 2 Warning, 3 Fault
      // Zählerstände (Summen) in Wh; angezeigt mit showEnergy: true.
      // Die Namen links müssen so bleiben (das Modul benutzt sie als Schlüssel).
      energy: {
        batteryCharge: r(383, "float64"), // Wh
        batteryDischarge: r(387, "float64"),
        gridBuy: r(359, "float64"),
        gridSell: r(363, "float64"),
        houseConsumption: r(379, "float64"),
        pvProduction: r(375, "float64")
      },
      soc: r(302, "uint16"),
      grid: r(315, "float32"), // positiv = Netzbezug
      pv: r(327, "float32"), // AC- und DC-PV zusammen
      house: r(343, "float32"),
      // EssDischargePower: positiv = Entladen, daher Faktor -1
      battery: r(415, "float32", { scale: -1 })
    }
  },

  // Huawei SUN2000 mit Smart Power Sensor und LUNA2000
  huawei: {
    connection: { unitId: 1, connectDelay: 2000 },
    registers: {
      pv: r(32064, "int32"),
      // Zähler meldet positiv = Einspeisung, daher Faktor -1
      grid: r(37113, "int32", { scale: -1 }),
      battery: r(37765, "int32"),
      soc: r(37760, "uint16", { scale: 0.1 }),
      // Wechselrichter-AC-Leistung minus Einspeisung
      house: [r(32080, "int32"), r(37113, "int32", { scale: -1 })]
    }
  }
};
