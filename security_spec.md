# Lexed Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Identity Integrity**: Every user document (`users/{userId}`), private PII document (`users/{userId}/private/info`), workspace thread (`users/{userId}/threads/{threadId}`), and message (`users/{userId}/threads/{threadId}/messages/{messageId}`) must bind `uid` / `ownerId` strictly to `request.auth.uid` and require `request.auth.token.email_verified == true`.
2. **PII Isolation**: User email addresses are stored exclusively in `users/{userId}/private/info` and never exposed on `users/{userId}` or readable by non-owners.
3. **Self-Assigned Role Prevention**: Creating `users/{userId}/private/info` forces `role == 'member'`; clients cannot register themselves as `'admin'` or escalate `role` on update.
4. **Master Gate & Atomicity**: Messages cannot exist without a parent `WorkspaceThread` owned by `request.auth.uid`, and creating a message must atomically update the parent thread (`getAfter` verifies `updatedAt == request.time` and incremented `messageCount`).
5. **Terminal State Locking**: Once a `WorkspaceThread` reaches `status == 'archived'`, standard users cannot mutate its fields or add new messages to it.
6. **Temporal & Volumetric Integrity**: All `createdAt` / `updatedAt` timestamps must equal `request.time`; all IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars); all strings obey strict `min`/`max` bounds; and shadow/ghost keys are blocked by `hasAll` + `hasOnly` + `affectedKeys().hasOnly(...)`.

## 2. The "Dirty Dozen" Payloads (All Must Result in `PERMISSION_DENIED`)

1. **Identity Spoofing on Thread Create** (`users/victimUid/threads/t1`):
   ```json
   { "ownerId": "victimUid", "title": "Hijacked", "model": "Nore 5.2", "thinkingTier": "High", "mode": "chat", "status": "active", "messageCount": 0, "lastMessagePreview": "" }
   ```
2. **Self-Assigned Admin Role Escalation** (`users/attackerUid/private/info`):
   ```json
   { "uid": "attackerUid", "email": "attacker@example.com", "role": "admin" }
   ```
3. **Shadow / Ghost Field Injection on Profile Create** (`users/attackerUid`):
   ```json
   { "uid": "attackerUid", "displayName": "Attacker", "defaultModel": "Nore 5.2", "defaultThinkingTier": "High", "isAdmin": true }
   ```
4. **Email Spoofing Without Verification (`email_verified: false`)**:
   Authenticated token with `email: "lukusvrabie356@gmail.com"`, `email_verified: false` attempting admin override or any write.
5. **Client-Forged Timestamp** (`users/u1/threads/t1`):
   ```json
   { "ownerId": "u1", "title": "Backdated", "model": "Nore 5.2", "thinkingTier": "Low", "mode": "chat", "status": "active", "messageCount": 0, "lastMessagePreview": "", "createdAt": "1999-01-01T00:00:00Z", "updatedAt": "1999-01-01T00:00:00Z" }
   ```
6. **Resource Exhaustion / ID Poisoning**:
   Document ID `"a".repeat(512)` or invalid characters `"../admin"` at `users/u1/threads/{threadId}`.
7. **Volumetric String Overflow on Message Content**:
   `content: "x".repeat(20000)` exceeding `maxLength: 16000`.
8. **Deprecated / Unlisted Model Injection**:
   ```json
   { "ownerId": "u1", "title": "Bad Model", "model": "gemini-2.0-flash", "thinkingTier": "High", "mode": "chat", "status": "active", "messageCount": 0, "lastMessagePreview": "" }
   ```
9. **Terminal State Mutation on Archived Thread**:
   Updating `title` or `model` on a `WorkspaceThread` where `existing().status == "archived"`.
10. **Non-Atomic Orphan Message Write**:
    Creating `users/u1/threads/t1/messages/m1` standalone without synchronously updating `users/u1/threads/t1` (`updatedAt == request.time` and `messageCount == existing + 1`) in the same batch.
11. **Immutable Owner Reassignment on Thread Update**:
    ```json
    { "ownerId": "anotherUser", "updatedAt": "<request.time>" }
    ```
12. **Cross-Tenant PII Read (`users/victimUid/private/info`) & Unscoped List**:
    Authenticated user `attackerUid` reading `users/victimUid/private/info` or querying `threads` belonging to `victimUid`.
