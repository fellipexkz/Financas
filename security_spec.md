# Security Specification — Finanças (`users/{userId}/financeData/current`)

## 1. Data Invariants
1. **Strict Ownership Isolation**: Only the authenticated user with `request.auth.uid == userId` and `request.auth.token.email_verified == true` may read, create, update, or delete `/users/{userId}/financeData/current`.
2. **No Cross-User Access / No List Queries**: No user may list `/users` or `/users/{otherUid}/financeData`, nor read any document outside their own `uid`.
3. **Strict Schema & No Shadow Fields**: Only the 30 keys declared in `firebase-blueprint.json` are accepted; unknown ghost fields (e.g., `isAdmin`, `role`, `isVerified`) are rejected.
4. **Immutability**: `ownerId` and `createdAt` cannot change after document creation.
5. **Temporal Integrity**: `createdAt` must equal `request.time` on create; `updatedAt` must equal `request.time` on create and update.
6. **Bounded Payloads**: Every list and string enforces strict upper bounds (e.g., `transactions <= 5000`, `activityLog <= 50`, `ownerId <= 128`, `primaryBankAccountId <= 128`) and ID regex guards.
7. **Default Deny**: All other Firestore paths are denied unconditionally.

## 2. The "Dirty Dozen" Attack Payloads
1. **Cross-user read**: Authenticated `userA` runs `getDoc('/users/userB/financeData/current')` → `PERMISSION_DENIED`.
2. **Cross-user write**: Authenticated `userA` runs `setDoc('/users/userB/financeData/current', ...)` → `PERMISSION_DENIED`.
3. **Identity spoofing**: `userA` writes to own path with `ownerId: "userB"` → `PERMISSION_DENIED`.
4. **Unverified email write**: `userA` with `email_verified: false` attempts read/write → `PERMISSION_DENIED`.
5. **Shadow/ghost field injection**: `userA` includes `isAdmin: true` or `role: "superadmin"` → `PERMISSION_DENIED`.
6. **Invalid theme enum**: `theme: "neon-hacker"` → `PERMISSION_DENIED`.
7. **Forged `createdAt` timestamp**: `createdAt` set to a client date instead of `request.time` → `PERMISSION_DENIED`.
8. **Mutating `createdAt` on update**: Update changes `createdAt` → `PERMISSION_DENIED`.
9. **Mutating `ownerId` on update**: Update changes `ownerId` → `PERMISSION_DENIED`.
10. **ID Poisoning**: `userId` containing `/` or >128 chars or invalid chars → `PERMISSION_DENIED`.
11. **Unbounded list DoS**: `transactions` array with `> 5000` elements or `activityLog > 50` → `PERMISSION_DENIED`.
12. **Type poisoning**: `transactions: "not-a-list"` or `clientUpdatedAt: "99999"` → `PERMISSION_DENIED`.
