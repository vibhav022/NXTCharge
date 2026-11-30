export type User = {
  id: string;
  name: string;
  email: string;
  role: string;
  email_verified?: boolean;
  is_demo?: number;
  verification_status?: string;
  mobile_verified?: boolean;
};

export type Charger = {
  id: string;
  name: string;
  area: string;
  connector: string;
  kw: number;
  price: number;
  solar: number;
  solar_capacity_kw?: number;
  solar_window_start?: number;
  solar_window_end?: number;
  solar_source?: string;
  charging_mode?: string;
  maintenance_mode?: number;
  pause_reason?: string;
  availability_state?: string;
  review_count?: number;
  average_rating?: number | null;
  solar_estimate?: {
    solarEnabled: boolean;
    solarCapacityKw: number;
    solarWindowLabel: string;
    sourceLabel: string;
    estimatedSolarSharePct: number;
    estimatedAvoidedCo2KgPerKwh: number;
    methodologyNote: string;
    isActualMeasurement: boolean;
  };
  compatibility?: {
    compatible: boolean;
    code: string;
    message: string;
    effectiveMaxKw: number;
    equipmentVerified: boolean;
  };
  distance_km?: number | null;
  earliest_available_at?: string;
  open_hour: number;
  close_hour: number;
  lat: number;
  lng: number;
  host_name?: string;
  host_verified?: number;
  host_identity_status?: string;
  host_mobile_verified?: number;
  location_type?: string;
  checklist_electrical_safety?: string;
  photos?: string[];
  status?: string;
  enabled?: number;
  suspended?: number;
  suspension_reason?: string;
  require_deposit?: number;
  deposit_amount_paise?: number;
  electrical_inspection_status?: string;
  earthing_status?: string;
  safety_manufacturer?: string;
  safety_model?: string;
  professional_inspection_status?: string;
  last_maintenance_date?: string;
  safety_equipment_status?: string;
  emergency_contact?: string;
  installation_doc_ref?: string;
  admin_safety_status?: string;
  admin_safety_note?: string;
  address?: string;
};

export type Vehicle = {
  id: string;
  name: string;
  registration_number?: string;
  manufacturer?: string;
  model?: string;
  vehicle_type?: string;
  connector: string;
  max_kw: number;
  verification_status?: string;
  verification_method?: string;
  verification_note?: string;
  is_gov_verified?: number;
  verified_at?: string | null;
};

export type Booking = {
  id: string;
  charger_name: string;
  area: string;
  status: string;
  start_at: string;
  end_at: string;
  access_code: string | null;
  vehicle_name: string;
  registration_number?: string;
  manufacturer?: string;
  model?: string;
  vehicle_type?: string;
  vehicle_verification_status?: string;
  address?: string | null;
  instructions?: string | null;
  exact_lat?: number | null;
  exact_lng?: number | null;
  photos?: string[];
  address_privacy_state?: string;
  address_unlock_at?: string;
  address_revealed_at?: string | null;
  expires_at?: string | null;
  decision_reason?: string | null;
  code_attempts?: number;
  code_locked?: number;
  code_used_at?: string | null;
  host_id?: string;
  host_name?: string;
  location_type?: string;
  energy_kwh?: number;
  cost_paise?: number;
  source?: string;
  rate: number;
  kw?: number;
  driver_name?: string;
};

export type HostBooking = {
  id: string;
  driver_id: string;
  charger_id: string;
  charger_name: string;
  charger_kw: number;
  start_at: string;
  end_at: string;
  status: string;
  rate: number;
  expires_at?: string | null;
  decision_reason?: string | null;
  code_attempts: number;
  code_locked: number;
  code_used_at?: string | null;
  driver_name: string;
  driver_identity_status: string;
  driver_mobile_verified: number;
  driver_is_demo: number;
  vehicle_name: string;
  registration_number: string;
  manufacturer: string;
  model: string;
  vehicle_type: string;
  vehicle_connector: string;
  vehicle_max_kw: number;
  vehicle_verification_status: string;
  vehicle_is_gov_verified: number;
  energy_kwh?: number;
  cost_paise?: number;
  source?: string;
};

export type IdentityVerification = {
  user_id: string;
  full_name: string;
  mobile_masked: string;
  mobile_verified: number;
  mobile_verified_at: string | null;
  gov_id_type: string | null;
  gov_id_masked: string;
  provider_id: string;
  provider_name: string;
  provider_reference: string | null;
  is_demo: number;
  consent_accepted: number;
  consent_at: string | null;
  status:
    | "not_verified"
    | "pending_verification"
    | "verified"
    | "rejected"
    | "action_required";
  status_reason: string | null;
  verified_at: string | null;
};

export type SafetyReport = {
  id: string;
  reporter_id: string;
  reported_user_id: string | null;
  reported_user_name?: string | null;
  reporter_name?: string;
  booking_id: string | null;
  charger_id: string | null;
  charger_name?: string | null;
  category: string;
  description: string;
  status: string;
  resolution_note?: string | null;
  created_at: string;
};

export type BlockedUser = {
  id: string;
  blocked_id: string;
  blocked_name: string;
  blocked_role: string;
  reason: string;
  created_at: string;
};

export type SecurityDashboardData = {
  identity: IdentityVerification;
  verificationCompletion: {
    items: {
      key: string;
      label: string;
      completed: boolean;
      required: boolean;
    }[];
    completedCount: number;
    totalCount: number;
    percentage: number;
    disclaimer: string;
  };
  vehicles: Vehicle[];
  upcomingVisits: {
    id: string;
    start_at: string;
    end_at: string;
    status: string;
    charger_name: string;
    counterpart_name: string;
  }[];
  pendingRequests: {
    id: string;
    start_at: string;
    end_at: string;
    expires_at?: string;
    status: string;
    charger_name: string;
    counterpart_name: string;
  }[];
  recentSecurityActivity: {
    id: string;
    event_type: string;
    target_type: string;
    target_id: string;
    summary: string;
    created_at: string;
  }[];
  reports: SafetyReport[];
  blockedUsers: BlockedUser[];
  safetyGuidelines: string[];
};

export type EvidenceAttachment = {
  id: string;
  booking_id: string | null;
  inspection_id: string | null;
  dispute_id: string | null;
  uploaded_by: string;
  uploader_name?: string;
  category: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  metadata_stripped: boolean;
  storage_backend: string;
  retention_until: string;
  created_at: string;
  download_url: string;
};

export type ChargingInspection = {
  id: string;
  booking_id: string;
  charger_id: string;
  submitted_by: string;
  submitted_by_name?: string;
  phase: "before" | "after";
  charger_condition: string;
  cable_condition: string;
  connector_condition: string;
  area_condition: string;
  visible_damage: number;
  newly_observed_damage: number;
  meter_reading: number;
  notes: string;
  submitted_at: string;
};

export type InspectionConfirmation = {
  id: string;
  inspection_id: string;
  booking_id: string;
  user_id: string;
  confirmed_by_name?: string;
  status: "confirmed" | "damage_reported";
  note: string;
  confirmed_at: string;
};

export type DepositRecord = {
  id?: string;
  booking_id: string;
  charging_cost_paise: number;
  deposit_amount_paise: number;
  total_demo_paise: number;
  adjustment_paise?: number;
  refunded_paise?: number;
  status: string;
  is_simulated: number;
  ledger_note: string;
};

export type BookingProtectionPayload = {
  booking_id: string;
  status: string;
  inspections: ChargingInspection[];
  confirmations: InspectionConfirmation[];
  evidence: EvidenceAttachment[];
  deposit: DepositRecord;
  electrical_safety: any;
  session: any;
  meter: { opening: number; closing?: number } | null;
  disputes: { id: string; reference_no: string; category: string; status: string; created_at: string }[];
  ocpp: {
    protocolVersion: string;
    hardwareConnected: boolean;
    measurementSource: string;
    remoteStatus: string;
    notice: string;
  };
};

export type Dispute = {
  id: string;
  reference_no: string;
  booking_id: string;
  charger_id: string;
  charger_name: string;
  charger_area: string;
  charger_suspended?: number;
  raised_by: string;
  raised_by_name: string;
  against_user_id: string;
  against_user_name?: string;
  category: string;
  description: string;
  incident_at: string;
  claimed_loss_paise: number;
  requested_resolution: string;
  contact_preference: string;
  status: string;
  priority: string;
  assigned_admin_id?: string | null;
  assigned_admin_name?: string | null;
  allow_reopen: number;
  resolution_summary: string;
  approved_compensation_paise: number;
  created_at: string;
  updated_at: string;
  start_at?: string;
  end_at?: string;
};

export type DisputeDetail = {
  dispute: Dispute & {
    charger_kw: number;
    charger_connector: string;
    location_type: string;
    booking_status: string;
    rate: number;
    vehicle_name: string;
    registration_number: string;
    manufacturer: string;
    model: string;
    vehicle_type: string;
    raised_by_role: string;
    against_user_role?: string;
  };
  messages: {
    id: string;
    sender_id: string;
    sender_name: string;
    sender_role: string;
    message: string;
    is_admin_request: number;
    created_at: string;
  }[];
  history: {
    id: string;
    from_status: string | null;
    to_status: string;
    changed_by_name?: string;
    note: string;
    created_at: string;
  }[];
  decisions: {
    id: string;
    admin_name: string;
    decision_type: string;
    notes: string;
    proposed_resolution: string;
    compensation_paise: number;
    created_at: string;
  }[];
  evidence: EvidenceAttachment[];
  inspections: ChargingInspection[];
  meter: { opening: number; closing?: number } | null;
  session: any;
  deposit: DepositRecord | null;
};
