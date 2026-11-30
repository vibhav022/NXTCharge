export interface SmartChargerTelemetrySnapshot {
  chargerId: string;
  protocolVersion: string;
  hardwareConnected: boolean;
  measurementSource: "host_entered_meter_readings";
  remoteStatus: "planned_not_connected";
  activeFaults: string[];
  plannedCapabilities: {
    key: string;
    label: string;
    status: "planned";
  }[];
  notice: string;
}

export interface SmartChargerGateway {
  getTelemetrySnapshot(chargerId: string): SmartChargerTelemetrySnapshot;
}

/**
 * Planned OCPP 2.0.1 hardware integration boundary.
 * Explicitly reports disconnected/planned status until physical OCPP-capable
 * EVSE hardware is provisioned and verified.
 */
export class PlannedOcppGateway implements SmartChargerGateway {
  getTelemetrySnapshot(chargerId: string): SmartChargerTelemetrySnapshot {
    return {
      chargerId,
      protocolVersion: "OCPP 2.0.1 (Planned)",
      hardwareConnected: false,
      measurementSource: "host_entered_meter_readings",
      remoteStatus: "planned_not_connected",
      activeFaults: [],
      plannedCapabilities: [
        {
          key: "hardware_metering",
          label: "Hardware-reported MeterValues telemetry",
          status: "planned",
        },
        {
          key: "remote_status",
          label: "Real-time OCPP StatusNotification",
          status: "planned",
        },
        {
          key: "fault_alerts",
          label: "Automated ground-fault & over-current alerts",
          status: "planned",
        },
        {
          key: "remote_control",
          label: "Authorized RemoteStartTransaction / RemoteStopTransaction",
          status: "planned",
        },
      ],
      notice:
        "No OCPP hardware is currently connected. All session kWh values use host-entered meter readings, and software incident reports do not disconnect physical electricity.",
    };
  }
}

export function getSmartChargerGateway(): SmartChargerGateway {
  return new PlannedOcppGateway();
}
