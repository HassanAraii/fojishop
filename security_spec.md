# Security Specification — Rooh e Rawah (Dukaan ka Khata)

## 1. Data Invariants
1. Every document lives under `/users/{userId}` and belongs exclusively to `userId`.
2. Only the authenticated, email-verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`) can read, list, create, update, or delete their own profile, customers, suppliers, entries, and expenses.
3. No blanket reads (`allow read: if isSignedIn();`) exist anywhere. All `allow list` rules explicitly verify `isOwner(userId) && resource.data.ownerId == request.auth.uid`.
4. `ownerId` and `createdAt` are immutable after document creation.
5. `createdAt` and `updatedAt` must strictly equal `request.time` (server timestamp). Offline writes use `serverTimestamp()` so Firestore evaluates them at upload time.
6. Every string field is bounded by `.size()` matching `firebase-blueprint.json`, every document ID matches `^[a-zA-Z0-9_\-]+$`, and ALL 25 elements (`items[0..24]`) in ledger entry `items` arrays are individually validated via `isValidItem`.
7. Every ledger entry references an existing customer (when `partyType == 'customer'`) or supplier (when `partyType == 'supplier'`) owned by the same user (`exists(...)` check on create).
8. Strict key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update) block shadow fields, with optional bounded `openingBalance`, `version`, and `clientUpdatedAt` metadata.
9. Cash sales collections are intentionally excluded.
10. Trash Box snapshots under `/users/{userId}/trash/{trashId}` are strictly owner-scoped, immutable (`allow update: if false`), bounded (`payloadJson <= 500000`), and permanently removable only by the verified owner.

## 2. Dirty Dozen Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Cross-tenant read**: User B reads `/users/userA/customers/c1`.
2. **Cross-tenant list**: User B queries `/users/userA/entries`.
3. **Unauthenticated write**: Signed-out caller writes `/users/userA/expenses/e1`.
4. **Unverified email write**: User A with `email_verified: false` creates a customer.
5. **Owner spoofing**: User A creates `/users/userA/customers/c1` with `ownerId: "userB"`.
6. **Shadow field injection (create)**: User A creates a customer with extra field `isAdmin: true`.
7. **Shadow field injection (update)**: User A updates a customer with extra field `verified: true`.
8. **Immutable field tampering**: User A updates `ownerId` or `createdAt` on an existing entry.
9. **Client-forged timestamp**: User A sets `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
10. **Negative / invalid amount**: User A creates an expense with `amount: -500` or `amount: "100"`.
11. **ID poisoning**: User A creates `/users/userA/customers/${'a'.repeat(200)}`.
12. **Unbounded array / orphaned entry**: User A creates a ledger entry with 30 items or a non-existent `partyId`.
