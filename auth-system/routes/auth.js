const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const User = require('../models/User');
const PendingSignup = require('../models/PendingSignup');
const { issueOtp, verifyOtp, invalidateOtp } = require('../utils/otp');
const { issueResetToken, peekResetToken, consumeResetToken } = require('../utils/resetToken');
const { sendOtpEmail, sendPasswordResetEmail } = require('../utils/email');
const { signToken, verifyToken } = require('../utils/jwt');
const googleOAuth = require('../utils/googleOAuth');
const {
  handleValidation,
  signupRules,
  googleSignupRules,
  signupEmailChangeRules,
  loginRules,
  otpRules,
  otpVerifyRules,
  googleOtpVerifyRules,
  forgotPasswordRules,
  resetPasswordRules,
} = require('../middleware/validate');
const {
  signupLimiter,
  loginLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
  forgotPasswordLimiter,
} = require('../middleware/rateLimiter');

const router = express.Router();
const SALT_ROUNDS = 12;
const GOOGLE_OAUTH_COOKIE = 'google_oauth_state';
const GOOGLE_SIGNUP_COOKIE = 'google_signup_token';
const GOOGLE_LOGIN_COOKIE = 'google_login_token';

function googleOAuthCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
    path: '/',
  };
}

function clearGoogleOAuthCookie(res) {
  res.clearCookie(GOOGLE_OAUTH_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

function getAppBaseUrl() {
  const baseUrl = process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!baseUrl) throw new Error('APP_BASE_URL is not configured');
  return new URL(baseUrl).origin;
}

function redirectGoogleError(res, error) {
  const url = new URL('/login.html', getAppBaseUrl());
  url.searchParams.set('error', error);
  return res.redirect(url.toString());
}

function googleSignupCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 15 * 60 * 1000,
    path: '/',
  };
}

function clearGoogleSignupCookie(res) {
  res.clearCookie(GOOGLE_SIGNUP_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

function googleLoginCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
    path: '/',
  };
}

function clearGoogleLoginCookie(res) {
  res.clearCookie(GOOGLE_LOGIN_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

function getGoogleFlowClaims(req, cookieName, purpose) {
  const token = req.cookies && req.cookies[cookieName];
  if (!token) return null;

  try {
    const claims = verifyToken(token);
    if (claims.purpose !== purpose || !claims.email) return null;
    if (purpose === 'google_signup' && (!claims.googleId || claims.emailVerified !== true)) return null;
    if (purpose === 'google_login' && !claims.userId) return null;
    return { ...claims, email: claims.email.toLowerCase() };
  } catch (err) {
    if (['JsonWebTokenError', 'NotBeforeError', 'TokenExpiredError'].includes(err.name)) {
      return null;
    }
    throw err;
  }
}

function getGoogleSignupClaims(req) {
  return getGoogleFlowClaims(req, GOOGLE_SIGNUP_COOKIE, 'google_signup');
}

function getGoogleLoginClaims(req) {
  return getGoogleFlowClaims(req, GOOGLE_LOGIN_COOKIE, 'google_login');
}

async function getGoogleLoginUser(req) {
  const claims = getGoogleLoginClaims(req);
  if (!claims) return null;

  const user = await User.findById(claims.userId);
  if (!user || user.email.toLowerCase() !== claims.email) return null;
  return { claims, user };
}

router.get('/google', (req, res, next) => {
  try {
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = googleOAuth.createCodeVerifier();
    const stateToken = signToken({
      purpose: 'google_oauth',
      state,
      nonce,
      codeVerifier,
    }, '10m');

    return res
      .cookie(GOOGLE_OAUTH_COOKIE, stateToken, googleOAuthCookieOptions())
      .redirect(googleOAuth.createAuthorizationUrl({
        state,
        nonce,
        codeChallenge: googleOAuth.createCodeChallenge(codeVerifier),
      }));
  } catch (err) {
    next(err);
  }
});

router.get('/google/callback', async (req, res, next) => {
  clearGoogleOAuthCookie(res);

  try {
    if (req.query.error) {
      const error = req.query.error === 'access_denied'
        ? 'google_cancelled'
        : 'google_auth_failed';
      return redirectGoogleError(res, error);
    }

    const stateCookie = req.cookies && req.cookies[GOOGLE_OAUTH_COOKIE];
    const { state, code } = req.query;
    if (!stateCookie || typeof state !== 'string' || typeof code !== 'string') {
      return redirectGoogleError(res, 'google_auth_failed');
    }

    let claims;
    try {
      claims = verifyToken(stateCookie);
    } catch (err) {
      if (['JsonWebTokenError', 'NotBeforeError', 'TokenExpiredError'].includes(err.name)) {
        return redirectGoogleError(res, 'google_auth_failed');
      }
      throw err;
    }

    if (claims.purpose !== 'google_oauth' || claims.state !== state) {
      return redirectGoogleError(res, 'google_auth_failed');
    }

    let identity;
    try {
      identity = await googleOAuth.exchangeCode({
        code,
        codeVerifier: claims.codeVerifier,
        expectedNonce: claims.nonce,
      });
    } catch (err) {
      if (err.code === 'GOOGLE_OAUTH_NOT_CONFIGURED') return next(err);
      if (err.code === 'GOOGLE_INVALID_ID_TOKEN' || err.code === 'GOOGLE_TOKEN_EXCHANGE_FAILED') {
        return redirectGoogleError(res, 'google_auth_failed');
      }
      return next(err);
    }

    if (
      !identity ||
      typeof identity.googleId !== 'string' ||
      typeof identity.email !== 'string' ||
      identity.emailVerified !== true
    ) {
      return redirectGoogleError(res, 'google_auth_failed');
    }

    const email = identity.email.toLowerCase();
    let user = await User.findByGoogleId(identity.googleId);

    if (user) {
      if (user.email.toLowerCase() !== email) {
        return redirectGoogleError(res, 'google_auth_failed');
      }
      await User.updateGoogleProfile(user.id, identity.picture);
      user = await User.findById(user.id);
    } else {
      const existingAccount = await User.findByEmailWithSecret(email);
      if (existingAccount) {
        if (existingAccount.google_id && existingAccount.google_id !== identity.googleId) {
          return redirectGoogleError(res, 'google_auth_failed');
        }
        const linked = await User.linkGoogleAccount(
          existingAccount.id,
          identity.googleId,
          identity.picture
        );
        if (!linked) return redirectGoogleError(res, 'google_auth_failed');
        await User.markEmailVerified(existingAccount.id);
        user = await User.findById(existingAccount.id);
      }
    }

    res.clearCookie('auth_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    });

    if (user) {
      const loginToken = signToken({
        purpose: 'google_login',
        userId: user.id,
        email: user.email,
      }, '10m');
      clearGoogleSignupCookie(res);
      return res
        .cookie(GOOGLE_LOGIN_COOKIE, loginToken, googleLoginCookieOptions())
        .redirect(new URL('/google-login-verify.html', getAppBaseUrl()).toString());
    }

    const signupToken = signToken({
      purpose: 'google_signup',
      googleId: identity.googleId,
      email,
      emailVerified: identity.emailVerified,
      picture: identity.picture,
    }, '15m');
    clearGoogleLoginCookie(res);
    return res
      .cookie(GOOGLE_SIGNUP_COOKIE, signupToken, googleSignupCookieOptions())
      .redirect(new URL('/google-signup.html', getAppBaseUrl()).toString());
  } catch (err) {
    next(err);
  }
});

router.post('/google/signup/context', (req, res) => {
  const claims = getGoogleSignupClaims(req);
  if (!claims) {
    return res.status(401).json({
      success: false,
      message: 'Your Google signup session expired. Please continue with Google again.',
    });
  }

  return res.json({ success: true, email: claims.email });
});

router.post(
  '/google/signup/start',
  signupLimiter,
  googleSignupRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const claims = getGoogleSignupClaims(req);
      if (!claims) {
        return res.status(401).json({
          success: false,
          message: 'Your Google signup session expired. Please continue with Google again.',
        });
      }

      const { username } = req.body;
      const { email, googleId, picture } = claims;

      if (await User.emailExists(email)) {
        return res.status(409).json({
          success: false,
          message: 'An account already uses this email. Continue with Google to sign in.',
        });
      }
      if (await User.usernameExists(username)) {
        return res.status(409).json({ success: false, message: 'Username is already taken.' });
      }

      const existingPending = await PendingSignup.findByEmail(email);
      if (existingPending && existingPending.google_id !== googleId) {
        return res.status(409).json({
          success: false,
          message: 'A signup is already pending for this email. Finish that signup first.',
        });
      }

      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), SALT_ROUNDS);
      const saved = await PendingSignup.upsert({
        username,
        email,
        passwordHash,
        googleId,
        profilePictureUrl: picture,
      });
      if (!saved) {
        return res.status(409).json({
          success: false,
          message: 'Signup details changed. Please continue with Google again.',
        });
      }

      const result = await otpCooldownGuard(res, () => issueOtp(email, 'signup'));
      if (!result) return;
      if (!(await sendOtpOrRespond(res, email, 'signup', result))) return;

      clearGoogleSignupCookie(res);
      return res.json({
        success: true,
        message: 'Verification code sent to your Google email address.',
        email,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post('/google/login/context', async (req, res, next) => {
  try {
    const login = await getGoogleLoginUser(req);
    if (!login) {
      return res.status(401).json({
        success: false,
        message: 'Your Google sign-in session expired. Continue with Google again.',
      });
    }

    return res.json({ success: true, email: login.user.email });
  } catch (err) {
    next(err);
  }
});

router.post('/google/login/start', otpRequestLimiter, async (req, res, next) => {
  try {
    const login = await getGoogleLoginUser(req);
    if (!login) {
      return res.status(401).json({
        success: false,
        message: 'Your Google sign-in session expired. Continue with Google again.',
      });
    }

    const result = await otpCooldownGuard(res, () => issueOtp(login.user.email, 'login'));
    if (!result) return;
    if (!(await sendOtpOrRespond(res, login.user.email, 'login', result))) return;

    return res.json({
      success: true,
      message: 'Verification code sent to your Google email address.',
      email: login.user.email,
      expiresInMinutes: result.expiresInMinutes,
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/google/login/verify',
  otpVerifyLimiter,
  googleOtpVerifyRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const login = await getGoogleLoginUser(req);
      if (!login) {
        return res.status(401).json({
          success: false,
          message: 'Your Google sign-in session expired. Continue with Google again.',
        });
      }

      const result = await verifyOtp(login.user.email, 'login', req.body.code);
      if (!result.success) {
        const messages = {
          not_found: 'No verification code found. Please request a new one.',
          expired: 'This code has expired. Please request a new one.',
          max_attempts: 'Too many incorrect attempts. Please request a new code.',
          invalid: 'Incorrect verification code.',
        };
        return res.status(400).json({ success: false, message: messages[result.reason] });
      }

      const token = signToken({
        userId: login.user.id,
        email: login.user.email,
        authMethod: 'google',
      });
      clearGoogleLoginCookie(res);
      return res
        .cookie('auth_token', token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        })
        .json({
          success: true,
          message: 'Email verified. You are signed in.',
          user: { id: login.user.id, username: login.user.username, email: login.user.email },
        });
    } catch (err) {
      next(err);
    }
  }
);

// Generic messages — never reveal whether an email/username exists.
const GENERIC_OTP_SENT = 'If the details are valid, a verification code has been sent.';
const GENERIC_RESET_SENT =
  'If an account with that email exists, a password reset link has been sent.';

async function otpCooldownGuard(res, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.code === 'OTP_COOLDOWN') {
      res.status(429).json({
        success: false,
        message: `Please wait ${err.retryAfter}s before requesting another code.`,
        retryAfter: err.retryAfter,
      });
      return null;
    }
    throw err;
  }
}

async function sendOtpOrRespond(res, email, purpose, result) {
  try {
    await sendOtpEmail(email, result.code, purpose, result.expiresInMinutes);
    return true;
  } catch (err) {
    await invalidateOtp(result.otpId);
    console.error('OTP email delivery failed:', err.message);
    res.status(503).json({
      success: false,
      message: 'Could not send the verification email. Check SMTP settings and try again.',
    });
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* SIGNUP                                                              */
/* ------------------------------------------------------------------ */

// Step 1: validate + stash pending signup + send OTP to email.
router.post('/signup/start', signupLimiter, signupRules, handleValidation, async (req, res, next) => {
  try {
    const { username, email, mobile = '', password } = req.body;
    const normalizedEmail = email.toLowerCase();

    if (await User.emailExists(normalizedEmail)) {
      return res.status(409).json({ success: false, message: 'Email is already registered' });
    }
    if (await User.usernameExists(username)) {
      return res.status(409).json({ success: false, message: 'Username is already taken' });
    }

    const existingPending = await PendingSignup.findByEmail(normalizedEmail);
    if (existingPending && existingPending.google_id) {
      return res.status(409).json({
        success: false,
        message: 'A Google signup is already pending for this email. Finish that signup first.',
      });
    }

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const saved = await PendingSignup.upsert({
      username,
      email: normalizedEmail,
      mobile: mobile || '',
      passwordHash,
    });
    if (!saved) {
      return res.status(409).json({
        success: false,
        message: 'Signup details changed. Please start signup again.',
      });
    }

    const result = await otpCooldownGuard(res, () => issueOtp(normalizedEmail, 'signup'));
    if (!result) return; // response already sent by guard

    if (!(await sendOtpOrRespond(res, normalizedEmail, 'signup', result))) return;

    res.json({
      success: true,
      message: 'Verification code sent to your email.',
      expiresInMinutes: result.expiresInMinutes,
      email: normalizedEmail,
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/signup/change-email',
  otpRequestLimiter,
  signupEmailChangeRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const { currentEmail, newEmail } = req.body;

      if (currentEmail === newEmail) {
        return res.status(400).json({
          success: false,
          message: 'Enter a different email address.',
        });
      }

      const pending = await PendingSignup.findByEmail(currentEmail);
      if (!pending) {
        return res.status(400).json({
          success: false,
          message: 'No pending signup found. Please start signup again.',
        });
      }
      if (pending.google_id) {
        return res.status(400).json({
          success: false,
          message: 'The verified email for a Google signup cannot be changed.',
        });
      }

      if (await User.emailExists(newEmail)) {
        return res.status(409).json({
          success: false,
          message: 'Email is already registered.',
        });
      }

      if (await PendingSignup.findByEmail(newEmail)) {
        return res.status(409).json({
          success: false,
          message: 'Another signup is already pending for this email.',
        });
      }

      const result = await otpCooldownGuard(res, () => issueOtp(newEmail, 'signup'));
      if (!result) return;
      if (!(await sendOtpOrRespond(res, newEmail, 'signup', result))) return;

      let updated;
      try {
        updated = await PendingSignup.updateEmail(currentEmail, newEmail);
      } catch (err) {
        await invalidateOtp(result.otpId);
        throw err;
      }

      if (!updated) {
        await invalidateOtp(result.otpId);
        return res.status(409).json({
          success: false,
          message: 'Signup details changed. Please start signup again.',
        });
      }

      return res.json({
        success: true,
        message: 'A new verification code was sent to your updated email.',
        expiresInMinutes: result.expiresInMinutes,
        email: newEmail,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Step 2: verify email OTP and create the account immediately.
router.post(
  '/signup/verify-otp',
  otpVerifyLimiter,
  otpVerifyRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const { email, code } = req.body;
      const normalizedEmail = email.toLowerCase();

      const pending = await PendingSignup.findByEmail(normalizedEmail);
      if (!pending) {
        return res.status(400).json({
          success: false,
          message: 'No pending signup found for this email. Please sign up again.',
        });
      }

      const result = await verifyOtp(normalizedEmail, 'signup', code);
      if (!result.success) {
        const messages = {
          not_found: 'No verification code found. Please request a new one.',
          expired: 'This code has expired. Please request a new one.',
          max_attempts: 'Too many incorrect attempts. Please request a new code.',
          invalid: 'Incorrect verification code.',
        };
        return res.status(400).json({ success: false, message: messages[result.reason] });
      }

      if (
        (await User.emailExists(normalizedEmail)) ||
        (await User.usernameExists(pending.username))
      ) {
        await PendingSignup.deleteByEmail(normalizedEmail);
        return res.status(409).json({
          success: false,
          message: 'This email or username was registered while signup was pending. Please start again.',
        });
      }

      let user;
      if (pending.google_id) {
        user = await User.createGoogleUser({
          username: pending.username,
          email: normalizedEmail,
          googleId: pending.google_id,
          passwordHash: pending.password_hash,
          profilePictureUrl: pending.profile_picture_url,
        });
      } else {
        user = await User.create({
          username: pending.username,
          email: normalizedEmail,
          mobile: pending.mobile || '',
          passwordHash: pending.password_hash,
        });
        await User.markEmailVerified(user.id);
      }
      await PendingSignup.deleteByEmail(normalizedEmail);

      const token = signToken({
        userId: user.id,
        email: user.email,
        authMethod: pending.google_id ? 'google' : 'email',
      });
      return res
        .cookie('auth_token', token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        })
        .json({
          success: true,
          message: 'Email verified. Account created successfully.',
          user: { id: user.id, username: user.username, email: user.email },
        });
    } catch (err) {
      next(err);
    }
  }
);

// Resend OTP for signup (subject to cooldown inside issueOtp).
router.post('/signup/resend-otp', otpRequestLimiter, otpRules, handleValidation, async (req, res, next) => {
  try {
    const { email } = req.body;
    const normalizedEmail = email.toLowerCase();

    const pending = await PendingSignup.findByEmail(normalizedEmail);
    if (!pending) {
      return res.status(400).json({
        success: false,
        message: 'No pending signup found for this email. Please sign up again.',
      });
    }

    const result = await otpCooldownGuard(res, () => issueOtp(normalizedEmail, 'signup'));
    if (!result) return;

    if (!(await sendOtpOrRespond(res, normalizedEmail, 'signup', result))) return;
    res.json({ success: true, message: 'Verification code resent.', expiresInMinutes: result.expiresInMinutes });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* LOGIN                                                               */
/* ------------------------------------------------------------------ */

// Verify credentials and create a session. OTP verification is required at signup only.
router.post('/login/start', loginLimiter, loginRules, handleValidation, async (req, res, next) => {
  try {
    const { identifier, password } = req.body;
    const user = await User.findByEmailOrUsernameWithSecret(identifier);

    // Same generic response whether the user exists or the password is wrong.
    const invalidCredsResponse = () =>
      res.status(401).json({ success: false, message: 'Invalid credentials' });

    if (!user) return invalidCredsResponse();

    const passwordOk = await bcrypt.compare(password, user.password_hash);
    if (!passwordOk) return invalidCredsResponse();

    if (!user.is_email_verified) {
      return res.status(403).json({
        success: false,
        message: 'Please verify your email before logging in.',
      });
    }

    const token = signToken({ userId: user.id, email: user.email, authMethod: 'email' });
    res
      .cookie('auth_token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      })
      .json({
        success: true,
        message: 'Login successful.',
        user: { id: user.id, username: user.username, email: user.email },
      });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  res.clearCookie('auth_token').json({ success: true, message: 'Logged out.' });
});

/* ------------------------------------------------------------------ */
/* FORGOT / RESET PASSWORD                                             */
/* ------------------------------------------------------------------ */

router.post(
  '/forgot-password',
  forgotPasswordLimiter,
  forgotPasswordRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const { email } = req.body;
      const normalizedEmail = email.toLowerCase();
      const user = await User.findByEmailWithSecret(normalizedEmail);

      // Always respond the same way to avoid leaking which emails are registered.
      if (user) {
        try {
          const { token, expiresInMinutes } = await issueResetToken(user.id);
          const appBaseUrl = process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL;
          const resetUrl = `${appBaseUrl}/reset-password.html?token=${token}`;
          await sendPasswordResetEmail(normalizedEmail, resetUrl, expiresInMinutes);
        } catch (err) {
          return next(err);
        }
      }

      res.json({ success: true, message: GENERIC_RESET_SENT });
    } catch (err) {
      next(err);
    }
  }
);

// Lets the reset-password page confirm a token is valid before showing the form.
router.get('/reset-password/validate', async (req, res, next) => {
  try {
    const { token } = req.query;
    if (!token || !(await peekResetToken(token))) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset link.' });
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/reset-password',
  resetPasswordRules,
  handleValidation,
  async (req, res, next) => {
    try {
      const { token, password } = req.body;
      const record = await consumeResetToken(token);
      if (!record) {
        return res.status(400).json({ success: false, message: 'Invalid or expired reset link.' });
      }

      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
      await User.updatePassword(record.user_id, passwordHash);

      res.json({ success: true, message: 'Password reset successfully. You can now log in.' });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
