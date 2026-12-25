const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const User = require('../models/User');
const bcrypt = require('bcrypt');
const crypto = require('crypto');

passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      callbackURL: process.env.GOOGLE_CALLBACK_URL,
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const googleId = profile.id;

        const email = profile.emails?.[0]?.value?.toLowerCase();

        // Check whether Google has verified the email.
        const isEmailVerified =
          profile._json?.email_verified === true ||
          profile.emails?.[0]?.verified === true;

        if (!email || !isEmailVerified) {
          return done(null, false);
        }

        // 1. Check whether this Google account already exists.
        let user = await User.findByGoogleId(googleId);

        if (user) {
          return done(null, user);
        }

        // 2. Check whether an account with this email already exists.
        user = await User.findByEmailWithSecret(email);

        if (user) {
          await User.linkGoogleAccount(user.id, googleId);
          await User.markEmailVerified(user.id);

          user = await User.findById(user.id);

          return done(null, user);
        }

        // 3. Generate a username for a new Google user.
        const baseUsername = (
          profile.displayName || email.split('@')[0]
        )
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '')
          .slice(0, 20) || 'googleuser';

        let username = baseUsername;
        let count = 1;

        while (await User.usernameExists(username)) {
          username = `${baseUsername.slice(0, 16)}${count++}`;
        }

        // 4. Generate a random password hash.
        const randomPassword = crypto.randomBytes(32).toString('hex');

        const passwordHash = await bcrypt.hash(randomPassword, 12);

        // 5. Create a new Google user.
        user = await User.createGoogleUser({
          username,
          email,
          googleId,
          passwordHash,
        });

        return done(null, user);

      } catch (error) {
        return done(error);
      }
    }
  )
);

module.exports = passport;