# Vastra Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Chief Curator Exclusivity**: Only an authenticated, email-verified user matching `kmbhanucharanreddy@gmail.com` can read, list, create, or delete documents in `/audit_logs/{logId}`.
2. **Email Verification Mandate**: Unverified accounts (`email_verified != true`) are rejected even if their email matches the admin email string.
3. **Immutable History (No Silent Edits)**: Updates to existing `/audit_logs/{logId}` documents are unconditionally denied (`allow update: if false`). Cleanup happens only via explicit Chief Curator `delete`.
4. **Server Timestamp Integrity**: Every `/audit_logs/{logId}` creation MUST set `timestamp == request.time` (Firestore `serverTimestamp()`). Client-forged or backdated timestamps are rejected.
5. **Identity Integrity**: Every `/audit_logs/{logId}` creation MUST satisfy `userEmail == request.auth.token.email`, `actorUid == request.auth.uid`, and `id == logId`.
6. **Strict Schema & Zero Shadow Fields**: Every write must pass `hasAll(...)` and `hasOnly(...)` with strict string `.size()` limits and path `isValidId()` regex validation (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
7. **Secure List Enforcement**: `allow list` on `/audit_logs` enforces `isChiefCurator() && resource.data.userEmail == request.auth.token.email` without invoking `get()` or `exists()`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **Unauthenticated Audit Write**: `request.auth == null` attempting `create` on `/audit_logs/aud-001`.
2. **Non-Admin User Audit Write**: Verified user `patron@example.com` attempting `create` on `/audit_logs/aud-002`.
3. **Unverified Admin Email Spoof**: Token with `email: "kmbhanucharanreddy@gmail.com"` and `email_verified: false` attempting `create` or `list` on `/audit_logs`.
4. **Shadow / Ghost Field Injection**: Chief Curator sending all valid fields plus `isSuperAdmin: true` or `bypass: true` to `/audit_logs/aud-004`.
5. **Forged Client Timestamp**: Chief Curator sending a backdated `timestamp: new Date('2020-01-01')` instead of `serverTimestamp()` (`request.time`).
6. **Spoofed Actor Email / UID**: Chief Curator sending `userEmail: "other@example.com"` or `actorUid: "forged_uid"` mismatching `request.auth`.
7. **In-Place Audit Tampering (`update`)**: Chief Curator attempting `update` on an existing `/audit_logs/aud-001` to rewrite `detail` or `outcome`.
8. **ID Poisoning Attack**: Attempting `create` with a 200-character or special-character document ID (`../admin;drop`) failing `isValidId(logId)`.
9. **Denial-of-Wallet Oversized Payload**: Chief Curator sending a 10KB string in `detail` (> 1000 chars) or `target` (> 160 chars).
10. **Invalid Enum Value**: Sending `action: "DROP_DATABASE"` or `outcome: "HACKED"` outside the blueprint allowlists.
11. **Unfiltered List Scrape by Non-Admin**: Authenticated non-admin attempting `list` on `/audit_logs` or `/inquiries`.
12. **Document ID Mismatch**: Path `/audit_logs/aud-100` with payload `{ id: "aud-999", ... }` failing `data.id == logId`.
