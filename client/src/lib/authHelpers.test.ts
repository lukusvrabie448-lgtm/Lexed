import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPasswordResetRedirectUrl,
  extractSignedInOpenId,
  formatOAuthCallbackError,
  parseLoginReturnQuery,
  validateEmailAuthSubmission,
} from "./authHelpers";

test("validateEmailAuthSubmission allows reset mode without password", () => {
  const result = validateEmailAuthSubmission({
    mode: "reset",
    email: "  alex@example.com ",
    password: "",
  });
  assert.deepEqual(result, { valid: true, email: "alex@example.com" });
});

test("validateEmailAuthSubmission rejects invalid email in reset mode", () => {
  const result = validateEmailAuthSubmission({
    mode: "reset",
    email: "not-an-email",
    password: "",
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.code, "auth/invalid-email");
  }
});

test("validateEmailAuthSubmission requires 6+ char password for signin and register", () => {
  const shortPw = validateEmailAuthSubmission({
    mode: "signin",
    email: "alex@example.com",
    password: "123",
  });
  assert.equal(shortPw.valid, false);

  const okRegister = validateEmailAuthSubmission({
    mode: "register",
    email: "alex@example.com",
    password: "secret99",
  });
  assert.deepEqual(okRegister, { valid: true, email: "alex@example.com" });
});

test("buildPasswordResetRedirectUrl builds valid origin return URL with fallback", () => {
  assert.equal(
    buildPasswordResetRedirectUrl("https://ais-dev-demo.us-east1.run.app/"),
    "https://ais-dev-demo.us-east1.run.app/login?passwordReset=1"
  );
  assert.equal(
    buildPasswordResetRedirectUrl("", "gen-lang-client-0931699024.firebaseapp.com"),
    "https://gen-lang-client-0931699024.firebaseapp.com/login?passwordReset=1"
  );
});

test("parseLoginReturnQuery detects passwordReset=1 and Google auth errors", () => {
  assert.deepEqual(parseLoginReturnQuery("?passwordReset=1"), {
    authError: null,
    authProvider: null,
    passwordResetCompleted: true,
  });

  assert.deepEqual(parseLoginReturnQuery("?authProvider=google&authError=access_denied"), {
    authError: "access_denied",
    authProvider: "google",
    passwordResetCompleted: false,
  });
});

test("extractSignedInOpenId distinguishes signed-in sessions from signed-out null responses", () => {
  assert.equal(
    extractSignedInOpenId({ result: { data: { json: { openId: "google:123" } } } }),
    "google:123"
  );
  assert.equal(
    extractSignedInOpenId({ result: { data: { openId: "google:456" } } }),
    "google:456"
  );
  assert.equal(extractSignedInOpenId({ result: { data: { json: null } } }), null);
  assert.equal(extractSignedInOpenId(null), null);
});

test("formatOAuthCallbackError handles cancellation, denial, and provider errors cleanly", () => {
  assert.equal(
    formatOAuthCallbackError("access_denied", null),
    "Google sign-in was cancelled. No changes were made."
  );
  assert.equal(
    formatOAuthCallbackError("user_cancelled", "Cancelled by user"),
    "Google sign-in was cancelled. No changes were made."
  );
  assert.equal(
    formatOAuthCallbackError("server_error", "Temporary Google error"),
    "Temporary Google error"
  );
});
