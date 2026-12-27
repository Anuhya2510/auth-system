const googleLoginEmail = document.getElementById('googleLoginEmail');
const googleLoginContextMsg = document.getElementById('googleLoginContextMsg');
const googleLoginOtpForm = document.getElementById('googleLoginOtpForm');
const googleLoginMsg = document.getElementById('googleLoginMsg');
const googleLoginSubmit = document.getElementById('googleLoginSubmit');

function setLoading(button, loading, loadingLabel) {
  const label = button.querySelector('.button-label');
  if (loading) {
    button.dataset.originalLabel = label.textContent;
    button.disabled = true;
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    label.textContent = loadingLabel;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.removeAttribute('aria-busy');
    label.textContent = button.dataset.originalLabel || label.textContent;
  }
}

const googleLoginTimer = createOtpTimer({
  timerEl: document.getElementById('googleLoginTimer'),
  resendBtn: document.getElementById('googleLoginResend'),
  seconds: 60,
  onResend: async () => {
    const { data, status } = await postJson('/api/auth/google/login/start');
    if (data.success) {
      showMsg(googleLoginMsg, data.message, 'success');
      googleLoginTimer.start();
    } else {
      showMsg(googleLoginMsg, data.message, 'error');
      if (status === 429) googleLoginTimer.start(data.retryAfter);
      else googleLoginTimer.start(0);
    }
  },
});

async function initializeGoogleLoginVerification() {
  const { data: context } = await postJson('/api/auth/google/login/context');
  if (!context.success) {
    showMsg(googleLoginContextMsg, context.message, 'error');
    return;
  }

  googleLoginEmail.textContent = context.email;

  const { data, status } = await postJson('/api/auth/google/login/start');
  if (status === 401) {
    showMsg(googleLoginContextMsg, data.message, 'error');
    return;
  }

  googleLoginOtpForm.classList.remove('hidden');
  if (data.success) {
    showMsg(googleLoginMsg, data.message, 'success');
    googleLoginTimer.start();
  } else if (status === 429) {
    showMsg(googleLoginMsg, data.message, 'error');
    googleLoginTimer.start(data.retryAfter);
  } else {
    showMsg(
      googleLoginMsg,
      `${data.message} If no code arrives, use Resend code. If delivery keeps failing, the site administrator needs to check email settings.`,
      'error'
    );
    googleLoginTimer.start(0);
  }
}

googleLoginOtpForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoading(googleLoginSubmit, true, 'Verifying…');

  let data;
  try {
    ({ data } = await postJson('/api/auth/google/login/verify', {
      code: document.getElementById('googleLoginCode').value.trim(),
    }));
  } finally {
    setLoading(googleLoginSubmit, false);
  }

  if (!data.success) {
    showMsg(googleLoginMsg, data.message, 'error');
    return;
  }

  showMsg(googleLoginMsg, `${data.message} Redirecting to your dashboard…`, 'success');
  setTimeout(() => (window.location.href = '/dashboard.html'), 1000);
});

initializeGoogleLoginVerification();
