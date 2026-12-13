import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_LIMITS,
  isAllowedModel,
  isValidFirestoreId,
  validateMessageInput,
} from './src/lib/lexedSchemas';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const specPath = path.resolve(process.cwd(), 'security_spec.md');

test('security artifacts exist and enforce Eight Pillars invariants', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
  const spec = fs.readFileSync(specPath, 'utf8');

  assert.match(rules, /rules_version = '2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /match \/private\/\{docId\}/);
  assert.match(rules, /match \/credits\/\{docId\}/);
  assert.match(rules, /match \/creditLedger\/\{entryId\}/);
  assert.match(rules, /getAfter\(/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);

  // Blueprint synchronization check
  assert.equal(
    blueprint.entities.ThreadMessage.properties.content.maxLength,
    SCHEMA_LIMITS.MESSAGE_CONTENT_MAX
  );
  assert.equal(
    blueprint.entities.WorkspaceThread.properties.title.maxLength,
    SCHEMA_LIMITS.THREAD_TITLE_MAX
  );
  assert.equal(blueprint.entities.CreditAccount.properties.dailyAllowance.type, 'number');
  assert.match(spec, /Dirty Dozen/);
});

test('Dirty Dozen payload guards reject hostile client inputs and paid/deprecated models', () => {
  // Payload 6: ID Poisoning
  assert.equal(isValidFirestoreId('a'.repeat(512)), false);
  assert.equal(isValidFirestoreId('../admin'), false);

  // Payload 7: Volumetric String Overflow
  assert.equal(validateMessageInput('x'.repeat(20000)).valid, false);

  // Payload 8: Deprecated or Paid-Only Model Injection
  assert.equal(isAllowedModel('gemini-2.0-flash'), false);
  assert.equal(isAllowedModel('gemini-1.5-pro'), false);
  assert.equal(isAllowedModel('gemini-4-neon'), false);
  assert.equal(isAllowedModel('gemini-4-carbon'), false);
  assert.equal(isAllowedModel('gemini-4-argon'), false);

  // Free-tier compatible models
  assert.equal(isAllowedModel('Nore 5.2'), true);
  assert.equal(isAllowedModel('gemini-4-hydrogen'), true);
  assert.equal(isAllowedModel('gemini-3.5-flash-lite'), true);
  assert.equal(isAllowedModel('openai/gpt-oss-120b'), true);
});
