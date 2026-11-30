export type SolarEstimate = {
  solarEnabled: boolean;
  solarCapacityKw: number;
  solarWindowLabel: string;
  sourceLabel:
    | "Solar-enabled charger"
    | "Estimated solar availability"
    | "Forecast-based recommendation"
    | "Measured renewable energy contribution"
    | "Grid power";
  estimatedSolarSharePct: number;
  estimatedAvoidedCo2KgPerKwh: number;
  methodologyNote: string;
  isActualMeasurement: boolean;
};

export interface SolarForecastProvider {
  id: string;
  estimateForWindow(params: {
    solar: boolean;
    solarCapacityKw: number;
    solarWindowStart: number;
    solarWindowEnd: number;
    solarSource: string;
    chargerKw: number;
    startIso?: string;
    endIso?: string;
  }): SolarEstimate;
}

/**
 * Modular solar availability forecaster based on IST daylight generation windows.
 * Never claims 100% renewable power solely from a host checkbox; all estimates are
 * transparently labeled alongside grid emission factor assumptions (~0.71 kg CO2/kWh CEA India baseline).
 */
class DaylightSolarForecastProvider implements SolarForecastProvider {
  id = "nxtcharge_ist_solar_forecast";

  estimateForWindow(params: {
    solar: boolean;
    solarCapacityKw: number;
    solarWindowStart: number;
    solarWindowEnd: number;
    solarSource: string;
    chargerKw: number;
    startIso?: string;
    endIso?: string;
  }): SolarEstimate {
    if (!params.solar) {
      return {
        solarEnabled: false,
        solarCapacityKw: 0,
        solarWindowLabel: "No rooftop solar declared",
        sourceLabel: "Grid power",
        estimatedSolarSharePct: 0,
        estimatedAvoidedCo2KgPerKwh: 0,
        methodologyNote:
          "Standard grid mix (~0.71 kg CO2/kWh India CEA weighted average baseline).",
        isActualMeasurement: false,
      };
    }

    const capKw = params.solarCapacityKw > 0 ? params.solarCapacityKw : 3.5;
    const wStart = Number.isFinite(params.solarWindowStart)
      ? params.solarWindowStart
      : 9;
    const wEnd = Number.isFinite(params.solarWindowEnd)
      ? params.solarWindowEnd
      : 16;

    // Default to midday solar overlap if no specific slot requested
    let overlapHours = Math.max(0, wEnd - wStart);
    let slotHours = overlapHours || 1;
    if (params.startIso && params.endIso) {
      const s = new Date(Date.parse(params.startIso) + 330 * 60000);
      const e = new Date(Date.parse(params.endIso) + 330 * 60000);
      const sh = s.getUTCHours() + s.getUTCMinutes() / 60;
      const eh = e.getUTCHours() + e.getUTCMinutes() / 60;
      slotHours = Math.max(0.5, eh - sh);
      overlapHours = Math.max(0, Math.min(eh, wEnd) - Math.max(sh, wStart));
    }

    const overlapRatio = Math.min(1, overlapHours / slotHours);
    const capacityRatio = Math.min(1, (capKw * 0.72) / Math.max(1, params.chargerKw));
    const estimatedSolarSharePct = Math.round(overlapRatio * capacityRatio * 85);
    const gridFactor = 0.71;
    const avoided = Number(
      ((estimatedSolarSharePct / 100) * gridFactor).toFixed(3),
    );

    const isActual = params.solarSource === "inverter_metered";

    return {
      solarEnabled: true,
      solarCapacityKw: capKw,
      solarWindowLabel: `${wStart}:00–${wEnd}:00 IST`,
      sourceLabel: isActual
        ? "Measured renewable energy contribution"
        : params.startIso
          ? "Estimated solar availability"
          : "Forecast-based recommendation",
      estimatedSolarSharePct,
      estimatedAvoidedCo2KgPerKwh: avoided,
      methodologyNote: isActual
        ? "Measured inverter telemetry contribution."
        : `Estimated solar contribution capped at <=85% based on declared ${capKw} kW rooftop array (${wStart}:00–${wEnd}:00 IST) vs ${params.chargerKw} kW charger load; India grid CO2 factor assumed 0.71 kg/kWh.`,
      isActualMeasurement: isActual,
    };
  }
}

const solarProvider = new DaylightSolarForecastProvider();

export function getSolarForecastProvider(): SolarForecastProvider {
  return solarProvider;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) *
      Math.cos(lat2 * rad) *
      Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return Number((12742 * Math.asin(Math.sqrt(Math.min(1, h)))).toFixed(2));
}
