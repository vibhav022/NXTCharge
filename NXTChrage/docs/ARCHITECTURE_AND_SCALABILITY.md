# NXTCharge Architecture, Security Model & Scalability Roadmap

## Current Deployment Architecture (Single-Instance SQLite Prototype)
- **Runtime**: Node.js (`v24+` with `node:sqlite`) + Express v5 API + React/Vite TypeScript SPA.
- **Persistence**: Single-file SQLite in **WAL mode** (`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`) with transactional write serialization (`BEGIN IMMEDIATE`) and indexed query paths (`idx_bookings_user`, `idx_bookings_status`, `idx_sessions_user`, `idx_notifications_user_read`, `idx_payments_booking`, `idx_reviews_charger`, `idx_unavail_charger`, `idx_disputes_status`).
- **Migrations**: Versioned schema migrations `001`–`010` in `server/migrations.ts` recorded in `schema_migrations`.
- **Database Backups**: On-demand snapshot backups via SQLite `VACUUM INTO` written to `./data/backups/` (outside public `dist/` assets).
- **Privacy & Storage Boundaries**:
  - Arrival codes are never stored in plaintext (`access_code=''`) and are derived in-memory with HMAC-SHA256 keyed by a server secret.
  - Private inspection and dispute evidence files undergo magic-byte validation, JPEG/PNG metadata stripping, SHA-256 digesting, and storage outside static web roots (`./data/private-evidence`), served only through authenticated participant/admin downloads.
  - Real-time SSE updates (`/api/updates`) are scoped per authenticated user ID.

> **Capacity Note:** The SQLite single-instance deployment is designed cleanly for local validation, ideathon demonstrations, and early pilot scale on a single host. Supporting high-concurrency nationwide load requires migrating stateful bottlenecks per the roadmap below.

## Production Multi-Instance Scalability Roadmap
1. **Managed PostgreSQL Cluster**: Replace SQLite with PostgreSQL (read replicas + PgBouncer connection pooling + range exclusion constraints on `(charger_id, tstzrange(start_at, end_at))`).
2. **Redis Session, Rate-Limit & Pub/Sub Layer**: Move express-rate-limit counters, ephemeral session cache/revocation lists, and SSE/WebSocket fan-out across instances into Redis.
3. **Private Object Storage**: Swap `LocalProtectedEvidenceStorage` behind `EvidenceStorageProvider` for S3/GCS private buckets with KMS encryption and short-lived pre-signed URLs.
4. **Background Job Workers**: Offload email/SMS OTP dispatch, webhook retries, booking expiry sweeps, solar forecast ingestion, and scheduled invoice/settlement reconciliation to BullMQ/Cloud Tasks workers.
5. **External Compliance Providers**: Connect `IdentityVerificationProvider` to DigiLocker/UIDAI-authorized KYC, `PaymentGateway` to Razorpay Route marketplace APIs, and `SmartChargerGateway` to OCPP 2.0.1 WebSocket gateway services.
6. **Observability & Edge Security**: Terminate TLS at a load balancer (Cloudflare/AWS ALB), ship structured redacted JSON logs + OpenTelemetry traces to APM, and back automated multi-region database snapshots.
