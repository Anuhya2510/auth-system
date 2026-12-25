const test = require('node:test');
const assert = require('node:assert/strict');
const { validationResult } = require('express-validator');
const { signupRules, googleSignupRules, signupEmailChangeRules } = require('../middleware/validate');

async function validateSignup(payload) {
  const req = { body: payload };
  await Promise.all(signupRules.map((rule) => rule.run(req)));
  return validationResult(req);
}

async function validateEmailChange(payload) {
  const req = { body: payload };
  await Promise.all(signupEmailChangeRules.map((rule) => rule.run(req)));
  return validationResult(req);
}

async function validateGoogleSignup(payload) {
  const req = { body: payload };
  await Promise.all(googleSignupRules.map((rule) => rule.run(req)));
  return validationResult(req);
}

test('signup validation does not require a mobile number', async () => {
  const result = await validateSignup({
    username: 'demouser',
    email: 'demo@example.com',
    password: 'StrongPass1!',
    confirmPassword: 'StrongPass1!',
  });

  assert.equal(result.isEmpty(), true, result.array().map((error) => error.msg).join(', '));
});

test('Google signup requires a valid username', async () => {
  const validResult = await validateGoogleSignup({ username: 'google_user' });
  const invalidResult = await validateGoogleSignup({ username: 'x!' });

  assert.equal(validResult.isEmpty(), true);
  assert.equal(invalidResult.isEmpty(), false);
});

test('email change requires valid current and new email addresses', async () => {
  const validResult = await validateEmailChange({
    currentEmail: 'current@example.com',
    newEmail: 'new@example.com',
  });
  const invalidResult = await validateEmailChange({
    currentEmail: 'not-an-email',
    newEmail: 'new@example.com',
  });

  assert.equal(validResult.isEmpty(), true);
  assert.equal(invalidResult.isEmpty(), false);
});
