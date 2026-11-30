import type { DatabaseSync } from "node:sqlite";

type Migration = {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
};

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
  }[];
  return cols.some((c) => c.name === column);
}

const migrations: Migration[] = [
  {
    version: 1,
    name: "001_identity_phone_and_vehicle_verification",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identity_verifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
          full_name TEXT NOT NULL,
          mobile_masked TEXT NOT NULL DEFAULT '',
          mobile_verified INTEGER NOT NULL DEFAULT 0 CHECK(mobile_verified IN (0,1)),
          mobile_verified_at TEXT,
          gov_id_type TEXT CHECK(gov_id_type IN ('demo_aadhaar','demo_dl','demo_passport','demo_voter_id','manual_gov_id')),
          gov_id_masked TEXT NOT NULL DEFAULT '',
          provider_id TEXT NOT NULL DEFAULT 'nxtcharge_demo_kyc',
          provider_name TEXT NOT NULL DEFAULT 'NXTCharge Demo KYC',
          provider_reference TEXT,
          is_demo INTEGER NOT NULL DEFAULT 1 CHECK(is_demo IN (0,1)),
          consent_accepted INTEGER NOT NULL DEFAULT 0 CHECK(consent_accepted IN (0,1)),
          consent_at TEXT,
          status TEXT NOT NULL DEFAULT 'not_verified' CHECK(status IN ('not_verified','pending_verification','verified','rejected','action_required')),
          status_reason TEXT,
          verified_at TEXT,
          reviewed_by TEXT REFERENCES users(id),
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS phone_verifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          mobile_masked TEXT NOT NULL,
          mobile_hash TEXT NOT NULL,
          otp_hash TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1)),
          expires_at TEXT NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      if (!hasColumn(db, "vehicles", "registration_number")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN registration_number TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "vehicles", "manufacturer")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN manufacturer TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "vehicles", "model")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN model TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "vehicles", "vehicle_type")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN vehicle_type TEXT NOT NULL DEFAULT '4W EV';`);
      }
      if (!hasColumn(db, "vehicles", "verification_status")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'pending_verification';`);
      }
      if (!hasColumn(db, "vehicles", "verification_method")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN verification_method TEXT NOT NULL DEFAULT 'format_check';`);
      }
      if (!hasColumn(db, "vehicles", "verification_note")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN verification_note TEXT DEFAULT '';`);
      }
      if (!hasColumn(db, "vehicles", "is_gov_verified")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN is_gov_verified INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "vehicles", "verified_at")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN verified_at TEXT;`);
      }
      if (!hasColumn(db, "vehicles", "created_at")) {
        db.exec(`ALTER TABLE vehicles ADD COLUMN created_at TEXT;`);
        db.exec(`UPDATE vehicles SET created_at = CURRENT_TIMESTAMP WHERE created_at IS NULL;`);
      }
    },
  },
  {
    version: 2,
    name: "002_charger_restricted_residential_access",
    up(db) {
      if (!hasColumn(db, "chargers", "location_type")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN location_type TEXT NOT NULL DEFAULT 'dedicated_parking';`);
      }
      if (!hasColumn(db, "chargers", "checklist_no_living_access")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN checklist_no_living_access INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "checklist_visitor_suitable")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN checklist_visitor_suitable INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "checklist_permission_confirmed")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN checklist_permission_confirmed INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "checklist_instructions_accurate")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN checklist_instructions_accurate INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "checklist_electrical_safety")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN checklist_electrical_safety TEXT NOT NULL DEFAULT 'awaiting_verification';`);
      }
      if (!hasColumn(db, "chargers", "photos_json")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN photos_json TEXT NOT NULL DEFAULT '[]';`);
      }
    },
  },
  {
    version: 3,
    name: "003_booking_approval_workflow_and_secure_access_codes",
    up(db) {
      db.exec(`
        DROP TRIGGER IF EXISTS booking_no_overlap;
        DROP TRIGGER IF EXISTS booking_no_overlap_update;
        DROP INDEX IF EXISTS bookings_overlap;

        CREATE TABLE bookings_v3 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          charger_id TEXT NOT NULL REFERENCES chargers(id),
          vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
          start_at TEXT NOT NULL,
          end_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending_approval' CHECK(status IN ('pending_approval','confirmed','rejected','expired','charging','completed','cancelled')),
          rate INTEGER NOT NULL,
          access_hash TEXT NOT NULL DEFAULT '',
          access_code TEXT NOT NULL DEFAULT '',
          code_nonce TEXT,
          code_version INTEGER NOT NULL DEFAULT 1,
          code_attempts INTEGER NOT NULL DEFAULT 0,
          code_locked INTEGER NOT NULL DEFAULT 0 CHECK(code_locked IN (0,1)),
          code_used_at TEXT,
          expires_at TEXT,
          reviewed_at TEXT,
          reviewed_by TEXT REFERENCES users(id),
          decision_reason TEXT,
          address_revealed_at TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO bookings_v3(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,created_at)
        SELECT id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,'',created_at FROM bookings;

        DROP TABLE bookings;
        ALTER TABLE bookings_v3 RENAME TO bookings;

        CREATE INDEX bookings_overlap ON bookings(charger_id,start_at,end_at,status);

        CREATE TRIGGER booking_no_overlap BEFORE INSERT ON bookings
        WHEN NEW.status IN ('pending_approval','confirmed','charging')
        BEGIN
          SELECT RAISE(ABORT,'slot_conflict')
          WHERE EXISTS(
            SELECT 1 FROM bookings
            WHERE charger_id=NEW.charger_id
              AND status IN ('pending_approval','confirmed','charging')
              AND start_at<NEW.end_at AND end_at>NEW.start_at
          );
        END;

        CREATE TRIGGER booking_no_overlap_update BEFORE UPDATE OF status,start_at,end_at ON bookings
        WHEN NEW.status IN ('pending_approval','confirmed','charging')
        BEGIN
          SELECT RAISE(ABORT,'slot_conflict')
          WHERE EXISTS(
            SELECT 1 FROM bookings
            WHERE id!=NEW.id
              AND charger_id=NEW.charger_id
              AND status IN ('pending_approval','confirmed','charging')
              AND start_at<NEW.end_at AND end_at>NEW.start_at
          );
        END;

        CREATE TABLE IF NOT EXISTS access_code_attempts (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          actor_id TEXT NOT NULL REFERENCES users(id),
          success INTEGER NOT NULL CHECK(success IN (0,1)),
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    },
  },
  {
    version: 4,
    name: "004_safety_reports_blocks_and_security_audit",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS safety_reports (
          id TEXT PRIMARY KEY,
          reporter_id TEXT NOT NULL REFERENCES users(id),
          reported_user_id TEXT REFERENCES users(id),
          booking_id TEXT REFERENCES bookings(id),
          charger_id TEXT REFERENCES chargers(id),
          category TEXT NOT NULL CHECK(category IN ('inappropriate_behavior','unauthorized_access','suspicious_activity','unsafe_facility','platform_support')),
          description TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','under_review','resolved','dismissed')),
          resolution_note TEXT,
          resolved_by TEXT REFERENCES users(id),
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS blocked_users (
          id TEXT PRIMARY KEY,
          blocker_id TEXT NOT NULL REFERENCES users(id),
          blocked_id TEXT NOT NULL REFERENCES users(id),
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(blocker_id, blocked_id)
        );

        CREATE TABLE IF NOT EXISTS security_audit_events (
          id TEXT PRIMARY KEY,
          actor_id TEXT REFERENCES users(id),
          event_type TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    },
  },
  {
    version: 5,
    name: "005_charging_inspections_and_private_evidence",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS charging_inspections (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          charger_id TEXT NOT NULL REFERENCES chargers(id),
          submitted_by TEXT NOT NULL REFERENCES users(id),
          phase TEXT NOT NULL CHECK(phase IN ('before','after')),
          charger_condition TEXT NOT NULL CHECK(charger_condition IN ('excellent','good','fair','damaged','unsafe')),
          cable_condition TEXT NOT NULL CHECK(cable_condition IN ('excellent','good','fair','damaged','unsafe')),
          connector_condition TEXT NOT NULL CHECK(connector_condition IN ('excellent','good','fair','damaged','unsafe')),
          area_condition TEXT NOT NULL DEFAULT 'good',
          visible_damage INTEGER NOT NULL DEFAULT 0 CHECK(visible_damage IN (0,1)),
          newly_observed_damage INTEGER NOT NULL DEFAULT 0 CHECK(newly_observed_damage IN (0,1)),
          meter_reading REAL NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          submitted_at TEXT NOT NULL,
          UNIQUE(booking_id, phase)
        );

        CREATE TABLE IF NOT EXISTS inspection_confirmations (
          id TEXT PRIMARY KEY,
          inspection_id TEXT NOT NULL REFERENCES charging_inspections(id),
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          user_id TEXT NOT NULL REFERENCES users(id),
          status TEXT NOT NULL CHECK(status IN ('confirmed','damage_reported')),
          note TEXT NOT NULL DEFAULT '',
          confirmed_at TEXT NOT NULL,
          UNIQUE(inspection_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS evidence_attachments (
          id TEXT PRIMARY KEY,
          booking_id TEXT REFERENCES bookings(id),
          inspection_id TEXT REFERENCES charging_inspections(id),
          dispute_id TEXT,
          uploaded_by TEXT NOT NULL REFERENCES users(id),
          category TEXT NOT NULL CHECK(category IN ('before_photo','after_photo','meter_photo','damage_photo','supporting_document')),
          original_name TEXT NOT NULL,
          safe_filename TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          metadata_stripped INTEGER NOT NULL DEFAULT 1 CHECK(metadata_stripped IN (0,1)),
          storage_backend TEXT NOT NULL DEFAULT 'local_private',
          retention_until TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 6,
    name: "006_disputes_messages_history_and_admin_decisions",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS disputes (
          id TEXT PRIMARY KEY,
          reference_no TEXT NOT NULL UNIQUE,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          charger_id TEXT NOT NULL REFERENCES chargers(id),
          raised_by TEXT NOT NULL REFERENCES users(id),
          against_user_id TEXT REFERENCES users(id),
          category TEXT NOT NULL CHECK(category IN (
            'charger_damage',
            'charging_cable_damage',
            'connector_damage',
            'property_damage',
            'unauthorized_access',
            'incorrect_electricity_billing',
            'unsafe_charging_equipment',
            'payment_issue',
            'inappropriate_behavior',
            'other_issue'
          )),
          description TEXT NOT NULL,
          incident_at TEXT NOT NULL,
          claimed_loss_paise INTEGER NOT NULL DEFAULT 0,
          requested_resolution TEXT NOT NULL CHECK(requested_resolution IN (
            'investigation',
            'billing_correction',
            'refund',
            'damage_compensation',
            'safety_action',
            'other_resolution'
          )),
          contact_preference TEXT NOT NULL DEFAULT 'in_app' CHECK(contact_preference IN ('in_app','email','phone')),
          status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN (
            'submitted',
            'under_review',
            'awaiting_response',
            'evidence_review',
            'resolved',
            'rejected',
            'appealed'
          )),
          priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','critical')),
          assigned_admin_id TEXT REFERENCES users(id),
          allow_reopen INTEGER NOT NULL DEFAULT 0 CHECK(allow_reopen IN (0,1)),
          resolution_summary TEXT NOT NULL DEFAULT '',
          approved_compensation_paise INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS dispute_messages (
          id TEXT PRIMARY KEY,
          dispute_id TEXT NOT NULL REFERENCES disputes(id),
          sender_id TEXT NOT NULL REFERENCES users(id),
          message TEXT NOT NULL,
          is_admin_request INTEGER NOT NULL DEFAULT 0 CHECK(is_admin_request IN (0,1)),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS dispute_status_history (
          id TEXT PRIMARY KEY,
          dispute_id TEXT NOT NULL REFERENCES disputes(id),
          from_status TEXT,
          to_status TEXT NOT NULL,
          changed_by TEXT REFERENCES users(id),
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS admin_dispute_decisions (
          id TEXT PRIMARY KEY,
          dispute_id TEXT NOT NULL REFERENCES disputes(id),
          admin_id TEXT NOT NULL REFERENCES users(id),
          decision_type TEXT NOT NULL CHECK(decision_type IN (
            'under_review',
            'request_evidence',
            'evidence_review',
            'resolve',
            'reject',
            'suspend_charger',
            'restrict_account',
            'allow_reopen',
            'appeal_review'
          )),
          notes TEXT NOT NULL,
          proposed_resolution TEXT NOT NULL DEFAULT '',
          compensation_paise INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 7,
    name: "007_deposits_electrical_safety_and_restrictions",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS deposit_records (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id),
          user_id TEXT NOT NULL REFERENCES users(id),
          charging_cost_paise INTEGER NOT NULL DEFAULT 0,
          deposit_amount_paise INTEGER NOT NULL DEFAULT 20000,
          total_demo_paise INTEGER NOT NULL DEFAULT 20000,
          adjustment_paise INTEGER NOT NULL DEFAULT 0,
          refunded_paise INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'not_required' CHECK(status IN (
            'not_required',
            'pending',
            'collected',
            'refund_pending',
            'refunded',
            'under_dispute',
            'adjustment_approved'
          )),
          is_simulated INTEGER NOT NULL DEFAULT 1 CHECK(is_simulated IN (0,1)),
          ledger_note TEXT NOT NULL DEFAULT 'Simulated payment ledger (demo only — no real money collected)',
          updated_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS charger_safety_inspections (
          id TEXT PRIMARY KEY,
          charger_id TEXT NOT NULL UNIQUE REFERENCES chargers(id),
          manufacturer TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          rated_power_kw REAL NOT NULL DEFAULT 7.4,
          connector_type TEXT NOT NULL DEFAULT 'Type 2',
          installation_location TEXT NOT NULL DEFAULT '',
          professional_inspection_status TEXT NOT NULL DEFAULT 'self_reported' CHECK(professional_inspection_status IN (
            'self_reported',
            'scheduled',
            'verified_by_electrician',
            'documentation_requested'
          )),
          last_maintenance_date TEXT NOT NULL DEFAULT '',
          safety_equipment_status TEXT NOT NULL DEFAULT 'mcb_rcd_installed',
          earthing_status TEXT NOT NULL DEFAULT 'self_reported' CHECK(earthing_status IN ('self_reported','verified','needs_check')),
          emergency_contact TEXT NOT NULL DEFAULT '',
          installation_doc_ref TEXT NOT NULL DEFAULT '',
          admin_safety_status TEXT NOT NULL DEFAULT 'pending' CHECK(admin_safety_status IN ('pending','approved','rejected','documentation_requested')),
          admin_safety_note TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS account_restrictions (
          id TEXT PRIMARY KEY,
          target_type TEXT NOT NULL CHECK(target_type IN ('user','charger')),
          target_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          lifted_at TEXT
        );
      `);

      if (!hasColumn(db, "chargers", "suspended")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "suspension_reason")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN suspension_reason TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "chargers", "require_deposit")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN require_deposit INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "deposit_amount_paise")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN deposit_amount_paise INTEGER NOT NULL DEFAULT 20000;`);
      }
      if (!hasColumn(db, "users", "suspended")) {
        db.exec(`ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "users", "suspension_reason")) {
        db.exec(`ALTER TABLE users ADD COLUMN suspension_reason TEXT NOT NULL DEFAULT '';`);
      }
    },
  },
  {
    version: 8,
    name: "008_auth_hardening_sessions_recovery_and_email_verification",
    up(db) {
      if (!hasColumn(db, "users", "email_verified")) {
        db.exec(`ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "users", "email_verified_at")) {
        db.exec(`ALTER TABLE users ADD COLUMN email_verified_at TEXT;`);
      }
      if (!hasColumn(db, "users", "failed_login_attempts")) {
        db.exec(`ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "users", "locked_until")) {
        db.exec(`ALTER TABLE users ADD COLUMN locked_until TEXT;`);
      }
      if (!hasColumn(db, "users", "is_demo")) {
        db.exec(`ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0;`);
      }

      if (!hasColumn(db, "sessions", "id")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN id TEXT NOT NULL DEFAULT '';`);
        db.exec(`UPDATE sessions SET id=token WHERE id='';`);
      }
      if (!hasColumn(db, "sessions", "created_at")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN created_at TEXT;`);
      }
      if (!hasColumn(db, "sessions", "last_seen_at")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;`);
      }
      if (!hasColumn(db, "sessions", "user_agent")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "sessions", "ip_hint")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN ip_hint TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "sessions", "revoked_at")) {
        db.exec(`ALTER TABLE sessions ADD COLUMN revoked_at TEXT;`);
      }

      db.exec(`
        UPDATE bookings SET access_code='' WHERE access_code != '';

        CREATE TABLE IF NOT EXISTS email_verifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          email TEXT NOT NULL,
          token_hash TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1)),
          expires_at TEXT NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          token_hash TEXT NOT NULL UNIQUE,
          used_at TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS login_attempts (
          id TEXT PRIMARY KEY,
          email_hash TEXT NOT NULL,
          ip_hint TEXT NOT NULL DEFAULT '',
          success INTEGER NOT NULL CHECK(success IN (0,1)),
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
    },
  },
  {
    version: 9,
    name: "009_charger_availability_meter_plausibility_and_payments",
    up(db) {
      if (!hasColumn(db, "chargers", "maintenance_mode")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN maintenance_mode INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "pause_reason")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN pause_reason TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "chargers", "charging_mode")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN charging_mode TEXT NOT NULL DEFAULT 'AC Level 2';`);
      }

      if (!hasColumn(db, "meter_log", "measurement_source")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN measurement_source TEXT NOT NULL DEFAULT 'host_entered_meter_readings';`);
      }
      if (!hasColumn(db, "meter_log", "rated_charger_kw")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN rated_charger_kw REAL NOT NULL DEFAULT 7.4;`);
      }
      if (!hasColumn(db, "meter_log", "vehicle_max_kw")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN vehicle_max_kw REAL NOT NULL DEFAULT 7.4;`);
      }
      if (!hasColumn(db, "meter_log", "session_duration_minutes")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN session_duration_minutes REAL NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "meter_log", "driver_confirmed_at")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN driver_confirmed_at TEXT;`);
      }
      if (!hasColumn(db, "meter_log", "plausibility_flag")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN plausibility_flag TEXT NOT NULL DEFAULT 'normal';`);
      }
      if (!hasColumn(db, "meter_log", "plausibility_note")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN plausibility_note TEXT NOT NULL DEFAULT '';`);
      }
      if (!hasColumn(db, "meter_log", "locked_finalized")) {
        db.exec(`ALTER TABLE meter_log ADD COLUMN locked_finalized INTEGER NOT NULL DEFAULT 0;`);
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS charger_unavailability (
          id TEXT PRIMARY KEY,
          charger_id TEXT NOT NULL REFERENCES chargers(id),
          start_at TEXT NOT NULL,
          end_at TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'maintenance' CHECK(kind IN ('maintenance','blocked_slot','safety_hold')),
          reason TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS billing_adjustments (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          requested_by TEXT NOT NULL REFERENCES users(id),
          approved_by TEXT REFERENCES users(id),
          original_cost_paise INTEGER NOT NULL,
          adjusted_cost_paise INTEGER NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );

        CREATE TABLE IF NOT EXISTS payment_orders (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          user_id TEXT NOT NULL REFERENCES users(id),
          provider_id TEXT NOT NULL,
          provider_order_id TEXT NOT NULL UNIQUE,
          idempotency_key TEXT NOT NULL UNIQUE,
          purpose TEXT NOT NULL DEFAULT 'charging_and_deposit' CHECK(purpose IN ('charging','deposit','charging_and_deposit')),
          charging_amount_paise INTEGER NOT NULL DEFAULT 0,
          deposit_amount_paise INTEGER NOT NULL DEFAULT 0,
          total_amount_paise INTEGER NOT NULL,
          platform_fee_paise INTEGER NOT NULL DEFAULT 0,
          host_net_paise INTEGER NOT NULL DEFAULT 0,
          commission_bps INTEGER NOT NULL DEFAULT 700,
          currency TEXT NOT NULL DEFAULT 'INR',
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','successful','failed','refund_pending','refunded','disputed')),
          is_simulated INTEGER NOT NULL DEFAULT 1 CHECK(is_simulated IN (0,1)),
          receipt_number TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS payment_transactions (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES payment_orders(id),
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          user_id TEXT NOT NULL REFERENCES users(id),
          provider_id TEXT NOT NULL,
          provider_payment_id TEXT UNIQUE,
          provider_signature TEXT NOT NULL DEFAULT '',
          amount_paise INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','processing','successful','failed','refund_pending','refunded','disputed')),
          failure_reason TEXT NOT NULL DEFAULT '',
          is_simulated INTEGER NOT NULL DEFAULT 1 CHECK(is_simulated IN (0,1)),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS payment_webhook_events (
          id TEXT PRIMARY KEY,
          provider_event_id TEXT NOT NULL UNIQUE,
          event_type TEXT NOT NULL,
          order_id TEXT,
          verified_signature INTEGER NOT NULL CHECK(verified_signature IN (0,1)),
          processed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS host_settlements (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id),
          host_id TEXT NOT NULL REFERENCES users(id),
          gross_paise INTEGER NOT NULL,
          platform_fee_paise INTEGER NOT NULL,
          net_payout_paise INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','settled','on_hold')),
          is_simulated INTEGER NOT NULL DEFAULT 1 CHECK(is_simulated IN (0,1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 10,
    name: "010_solar_schedule_reviews_notifications_and_indexes",
    up(db) {
      if (!hasColumn(db, "chargers", "solar_capacity_kw")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN solar_capacity_kw REAL NOT NULL DEFAULT 0;`);
      }
      if (!hasColumn(db, "chargers", "solar_window_start")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN solar_window_start INTEGER NOT NULL DEFAULT 9;`);
      }
      if (!hasColumn(db, "chargers", "solar_window_end")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN solar_window_end INTEGER NOT NULL DEFAULT 16;`);
      }
      if (!hasColumn(db, "chargers", "solar_source")) {
        db.exec(`ALTER TABLE chargers ADD COLUMN solar_source TEXT NOT NULL DEFAULT 'none';`);
      }

      if (!hasColumn(db, "notifications", "category")) {
        db.exec(`ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT 'booking';`);
      }
      if (!hasColumn(db, "notifications", "related_booking_id")) {
        db.exec(`ALTER TABLE notifications ADD COLUMN related_booking_id TEXT;`);
      }
      if (!hasColumn(db, "notifications", "read_at")) {
        db.exec(`ALTER TABLE notifications ADD COLUMN read_at TEXT;`);
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS booking_reviews (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id),
          charger_id TEXT NOT NULL REFERENCES chargers(id),
          reviewer_id TEXT NOT NULL REFERENCES users(id),
          reviewee_id TEXT NOT NULL REFERENCES users(id),
          reviewer_role TEXT NOT NULL CHECK(reviewer_role IN ('driver','host')),
          category_1 INTEGER NOT NULL CHECK(category_1 BETWEEN 1 AND 5),
          category_2 INTEGER NOT NULL CHECK(category_2 BETWEEN 1 AND 5),
          category_3 INTEGER NOT NULL CHECK(category_3 BETWEEN 1 AND 5),
          category_4 INTEGER NOT NULL CHECK(category_4 BETWEEN 1 AND 5),
          overall_rating INTEGER NOT NULL CHECK(overall_rating BETWEEN 1 AND 5),
          comment TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','flagged','hidden','removed')),
          flag_reason TEXT NOT NULL DEFAULT '',
          appeal_reason TEXT NOT NULL DEFAULT '',
          moderated_by TEXT REFERENCES users(id),
          created_at TEXT NOT NULL,
          UNIQUE(booking_id, reviewer_id)
        );

        CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status, start_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires);
        CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_payments_booking ON payment_orders(booking_id, status);
        CREATE INDEX IF NOT EXISTS idx_reviews_charger ON booking_reviews(charger_id, status);
        CREATE INDEX IF NOT EXISTS idx_unavail_charger ON charger_unavailability(charger_id, start_at, end_at);
        CREATE INDEX IF NOT EXISTS idx_disputes_status ON disputes(status, priority, updated_at);
      `);
    },
  },
];

export function runMigrations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const appliedRows = db
    .prepare("SELECT version FROM schema_migrations")
    .all() as { version: number }[];
  const applied = new Set(appliedRows.map((r) => r.version));

  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    const needsFkOff = m.version === 3;
    if (needsFkOff) db.exec("PRAGMA foreign_keys=OFF;");
    db.exec("BEGIN IMMEDIATE");
    try {
      m.up(db);
      db.prepare("INSERT INTO schema_migrations(version, name) VALUES(?, ?)").run(
        m.version,
        m.name,
      );
      db.exec("COMMIT");
    } catch (e) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error if already aborted
      }
      if (needsFkOff) db.exec("PRAGMA foreign_keys=ON;");
      throw e;
    }
    if (needsFkOff) {
      db.exec("PRAGMA foreign_keys=ON;");
      db.exec("PRAGMA foreign_key_check;");
    }
  }
}
