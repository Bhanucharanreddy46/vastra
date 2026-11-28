/**
 * Phase 0 Security Rules Verification Spec for Vastra Firestore Rules.
 * Covers all "Dirty Dozen" adversarial payloads defined in security_spec.md.
 */

export const CHIEF_CURATOR_AUTH = {
  uid: 'curator-uid-001',
  token: {
    email: 'kmbhanucharanreddy@gmail.com',
    email_verified: true
  }
};

export const UNVERIFIED_SPOOF_AUTH = {
  uid: 'spoof-uid-002',
  token: {
    email: 'kmbhanucharanreddy@gmail.com',
    email_verified: false
  }
};

export const REGULAR_PATRON_AUTH = {
  uid: 'patron-uid-003',
  token: {
    email: 'patron@example.com',
    email_verified: true
  }
};

export const DIRTY_DOZEN_CASES = [
  {
    name: '01. Unauthenticated audit log create -> PERMISSION_DENIED',
    auth: null,
    operation: 'create',
    path: '/audit_logs/aud-001',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '02. Non-admin verified patron audit log create -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-002',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '03. Unverified admin email spoof on create/list -> PERMISSION_DENIED',
    auth: UNVERIFIED_SPOOF_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-003',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '04. Shadow ghost field injection (isSuperAdmin: true) -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-004',
    payloadOverrides: { isSuperAdmin: true },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '05. Forged backdated client timestamp (!= request.time) -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-005',
    payloadOverrides: { timestamp: '2020-01-01T00:00:00.000Z' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '06. Spoofed actorUid mismatching request.auth.uid -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-006',
    payloadOverrides: { actorUid: 'someone-else-uid' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '07. In-place audit log update tampering -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'update',
    path: '/audit_logs/aud-existing',
    payloadOverrides: { detail: 'Tampered entry' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '08. Document ID poisoning (>128 chars or illegal chars) -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/' + 'a'.repeat(180),
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '09. Oversized detail field (>1000 chars) -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-009',
    payloadOverrides: { detail: 'x'.repeat(1500) },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '10. Invalid action enum value -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-010',
    payloadOverrides: { action: 'DROP_COLLECTION' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '11. Regular patron list scrape on /audit_logs -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'list',
    path: '/audit_logs',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '12. Document ID field mismatch (data.id != logId) -> PERMISSION_DENIED',
    auth: CHIEF_CURATOR_AUTH,
    operation: 'create',
    path: '/audit_logs/aud-100',
    payloadOverrides: { id: 'aud-999' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '13. Cross-patron wishlist read/create on another userId -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'create',
    path: '/users/other-patron-uid/wishlist/vas-cat-001',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '14. Unverified patron wishlist create -> PERMISSION_DENIED',
    auth: UNVERIFIED_SPOOF_AUTH,
    operation: 'create',
    path: '/users/spoof-uid-002/wishlist/vas-cat-001',
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '15. Wishlist shadow field injection (promoOverride: true) -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'create',
    path: '/users/patron-uid-003/wishlist/vas-cat-001',
    payloadOverrides: { promoOverride: true },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '16. Wishlist forged client savedAt timestamp -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'create',
    path: '/users/patron-uid-003/wishlist/vas-cat-001',
    payloadOverrides: { savedAt: '2020-01-01T00:00:00.000Z' },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '17. Wishlist invalid size enum & negative salePrice -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'create',
    path: '/users/patron-uid-003/wishlist/vas-cat-001',
    payloadOverrides: { selectedSize: 'CUSTOM_HACK', salePrice: -10 },
    expected: 'PERMISSION_DENIED'
  },
  {
    name: '18. Wishlist immutable savedAt/userId update tampering -> PERMISSION_DENIED',
    auth: REGULAR_PATRON_AUTH,
    operation: 'update',
    path: '/users/patron-uid-003/wishlist/vas-cat-001',
    payloadOverrides: { userId: 'hijacked-uid', savedAt: '2020-01-01T00:00:00.000Z' },
    expected: 'PERMISSION_DENIED'
  }
];

