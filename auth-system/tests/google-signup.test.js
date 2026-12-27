const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const nodemailer = require('nodemailer');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'google-signup-test-secret-that-is-only-used-in-tests';
process.env.TURSO_DATABASE_URL = 'file::memory:';
process.env.TURSO_AUTH_TOKEN = '';
process.env.TURSO_DB_URL = '';
process.env.TURSO_DB_AUTH_TOKEN = '';
process.env.SMTP_HOST = 'smtp.test';
process.env.SMTP_USER = 'test@example.com';
process.env.SMTP_PASS = 'test-password';

const sentMessages = [];
let failEmailDelivery = false;
nodemailer.createTransport = () => ({
  sendMail: async (message) => {
    if (failEmailDelivery) {
      const error = new Error('test email delivery failure');
      error.code = 'TEST_EMAIL_DELIVERY_FAILED';
      throw error;
    }
    sentMessages.push(message);
    return { messageId: 'google-signup-test' };
  },
});

const app = require('../server');
const { initDb } = require('../config/db');
const PendingSignup = require('../models/PendingSignup');
const User = require('../models/User');
const { signToken } = require('../utils/jwt');

test('new Google signups create a user only after email OTP verification', async (t) => {
  await initDb();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  const email = 'google-signup-test@example.com';
  const googleId = 'google-signup-test-id';
  const profilePictureUrl = 'https://lh3.googleusercontent.com/a/google-signup-test';
  const token = signToken({
    purpose: 'google_signup',
    googleId,
    email,
    emailVerified: true,
    picture: profilePictureUrl,
  }, '15m');
  const cookie = `google_signup_token=${token}`;
  const post = (path, body, includeCookie = true) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(includeCookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });

  const missingContext = await post('/api/auth/google/signup/context', {}, false);
  assert.equal(missingContext.status, 401);

  const start = await post('/api/auth/google/signup/start', { username: 'google_test_user' });
  const startBody = await start.json();
  assert.equal(start.status, 200);
  assert.equal(startBody.email, email);
  assert.equal(await User.emailExists(email), false);
  assert.equal((await PendingSignup.findByEmail(email)).google_id, googleId);
  assert.equal(sentMessages.length, 1);

  const code = sentMessages[0].text.match(/\[(\d{6})\]/)[1];
  const verification = await post(
    '/api/auth/signup/verify-otp',
    { email, purpose: 'signup', code },
    false
  );
  const verificationBody = await verification.json();

  assert.equal(verification.status, 200);
  assert.equal(verificationBody.success, true);
  assert.match(verification.headers.get('set-cookie') || '', /auth_token=.*HttpOnly/i);

  const user = await User.findByEmailWithSecret(email);
  assert.equal(user.username, 'google_test_user');
  assert.equal(user.google_id, googleId);
  assert.equal(user.profile_picture_url, profilePictureUrl);
  assert.equal(user.is_email_verified, 1);
  assert.equal(await PendingSignup.findByEmail(email), null);
  const sessionCookie = verification.headers.get('set-cookie').match(/auth_token=([^;]+)/)[1];
  const profileResponse = await fetch(`${origin}/api/me`, {
    headers: { Cookie: `auth_token=${sessionCookie}` },
  });
  const profileBody = await profileResponse.json();
  assert.equal(profileBody.authMethod, 'google');
  assert.equal(profileBody.user.profile_picture_url, profilePictureUrl);
});

test('Google sign-ins require email OTP verification before creating a session', async (t) => {
  sentMessages.length = 0;
  const email = 'google-login-test@example.com';
  const user = await User.createGoogleUser({
    username: 'google_login_test_user',
    email,
    googleId: 'google-login-test-id',
    passwordHash: await bcrypt.hash('test-only-password', 4),
  });

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  const token = signToken({
    purpose: 'google_login',
    userId: user.id,
    email,
  }, '10m');
  const cookie = `google_login_token=${token}`;
  const post = (path, body = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });

  const context = await post('/api/auth/google/login/context');
  const contextBody = await context.json();
  assert.equal(context.status, 200);
  assert.equal(contextBody.email, email);

  const start = await post('/api/auth/google/login/start');
  const startBody = await start.json();
  assert.equal(start.status, 200);
  assert.equal(startBody.success, true);
  assert.doesNotMatch(start.headers.get('set-cookie') || '', /auth_token=/i);
  assert.equal(sentMessages.length, 1);

  const code = sentMessages[0].text.match(/code is (\d{6})/)[1];
  const verification = await post('/api/auth/google/login/verify', { code });
  const verificationBody = await verification.json();

  assert.equal(verification.status, 200);
  assert.equal(verificationBody.success, true);
  assert.match(verification.headers.get('set-cookie') || '', /auth_token=.*HttpOnly/i);
  const sessionCookie = verification.headers.get('set-cookie').match(/auth_token=([^;]+)/)[1];
  const profileResponse = await fetch(`${origin}/api/me`, {
    headers: { Cookie: `auth_token=${sessionCookie}` },
  });
  assert.equal((await profileResponse.json()).authMethod, 'google');
});

test('Google login OTP can be retried after email delivery fails', async (t) => {
  sentMessages.length = 0;
  const email = 'google-login-retry-test@example.com';
  const user = await User.createGoogleUser({
    username: 'google_login_retry_test_user',
    email,
    googleId: 'google-login-retry-test-id',
    passwordHash: await bcrypt.hash('test-only-password', 4),
  });

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const token = signToken({
    purpose: 'google_login',
    userId: user.id,
    email,
  }, '10m');
  const post = () => fetch(`${origin}/api/auth/google/login/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `google_login_token=${token}`,
    },
    body: JSON.stringify({}),
  });

  t.after(async () => {
    failEmailDelivery = false;
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  failEmailDelivery = true;
  const failedDelivery = await post();
  assert.equal(failedDelivery.status, 503);
  assert.equal((await failedDelivery.json()).success, false);

  failEmailDelivery = false;
  const retry = await post();
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).success, true);
  assert.equal(sentMessages.length, 1);
});

test('regular email signup still verifies OTP before creating an email session', async (t) => {
  sentMessages.length = 0;
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  const email = 'email-otp-google-regression@example.com';
  const start = await fetch(`${origin}/api/auth/signup/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'email_otp_regression',
      email,
      password: 'StrongPass9!',
      confirmPassword: 'StrongPass9!',
    }),
  });
  assert.equal(start.status, 200);
  assert.equal(sentMessages.length, 1);
  const code = sentMessages[0].text.match(/\[(\d{6})\]/)[1];
  const verification = await fetch(`${origin}/api/auth/signup/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, purpose: 'signup', code }),
  });
  assert.equal(verification.status, 200);
  const sessionCookie = verification.headers.get('set-cookie').match(/auth_token=([^;]+)/)[1];
  const profileResponse = await fetch(`${origin}/api/me`, {
    headers: { Cookie: `auth_token=${sessionCookie}` },
  });
  const profileBody = await profileResponse.json();
  assert.equal(profileBody.authMethod, 'email');
  assert.equal(profileBody.user.email, email);
});
