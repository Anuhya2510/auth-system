const signupEmailStorageKey = 'pendingSignupEmail';
const verificationFlow = document.getElementById('verificationFlow');
const verifyContextMsg = document.getElementById('verifyContextMsg');
const otpForm = document.getElementById('otpForm');
const otpMsg = document.getElementById('otpMsg');
const otpEmailAddress = document.getElementById('otpEmailAddress');
const otpEmailInput = document.getElementById('otpEmailInput');
const otpEmailEdit = document.getElementById('otpEmailEdit');
const otpEmailEditMsg = document.getElementById('otpEmailEditMsg');
const updateOtpEmailBtn = document.getElementById('updateOtpEmailBtn');
const cancelOtpEmailEditBtn = document.getElementById('cancelOtpEmailEditBtn');
let pendingEmail = sessionStorage.getItem(signupEmailStorageKey);

if (pendingEmail === 'undefined' || pendingEmail === 'null') {
  sessionStorage.removeItem(signupEmailStorageKey);
  pendingEmail = null;
}

function clearMsg(element) {
  element.textContent = '';
  element.className = 'msg';
}

function setLoading(button, loading, loadingLabel) {
  const label = button.querySelector('.button-label');
  const originalLabel = label ? label.textContent : button.textContent;
  if (loading) {
    button.dataset.originalLabel = originalLabel;
    button.disabled = true;
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    if (label) {
      label.textContent = loadingLabel;
    } else {
      button.textContent = loadingLabel;
    }
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.removeAttribute('aria-busy');
    if (label) {
      label.textContent = button.dataset.originalLabel || label.textContent;
    } else {
      button.textContent = button.dataset.originalLabel || button.textContent;
    }
  }
}

const otpTimer = createOtpTimer({
  timerEl: document.getElementById('otpTimer'),
  resendBtn: document.getElementById('resendOtpBtn'),
  seconds: 60,
  onResend: async () => {
    const { data } = await postJson('/api/auth/signup/resend-otp', {
      email: pendingEmail,
      purpose: 'signup',
    });
    if (data.success) {
      showMsg(otpMsg, data.message, 'success');
      otpTimer.start();
    } else {
      showMsg(otpMsg, data.message, 'error');
      if (data.retryAfter) otpTimer.start(data.retryAfter);
    }
  },
});

if (pendingEmail) {
  otpEmailAddress.textContent = pendingEmail;
  otpEmailInput.value = pendingEmail;
  otpTimer.start();
} else {
  verificationFlow.classList.add('hidden');
  showMsg(
    verifyContextMsg,
    'No signup is awaiting verification. Start again from the signup page.',
    'error'
  );
}

document.getElementById('editOtpEmailBtn').addEventListener('click', () => {
  otpEmailInput.value = pendingEmail;
  clearMsg(otpEmailEditMsg);
  otpEmailEdit.classList.remove('hidden');
  otpForm.classList.add('hidden');
  otpEmailInput.focus();
});

cancelOtpEmailEditBtn.addEventListener('click', () => {
  otpEmailInput.value = pendingEmail;
  clearMsg(otpEmailEditMsg);
  otpEmailEdit.classList.add('hidden');
  otpForm.classList.remove('hidden');
});

otpEmailInput.addEventListener('input', () => clearMsg(otpEmailEditMsg));

updateOtpEmailBtn.addEventListener('click', async () => {
  if (!otpEmailInput.reportValidity()) return;

  const newEmail = otpEmailInput.value.trim();
  if (newEmail.toLowerCase() === pendingEmail.toLowerCase()) {
    setLoading(updateOtpEmailBtn, true, 'Sending code…');

    let data;
    try {
      ({ data } = await postJson('/api/auth/signup/resend-otp', {
        email: pendingEmail,
        purpose: 'signup',
      }));
    } finally {
      setLoading(updateOtpEmailBtn, false);
    }

    if (!data.success) {
      showMsg(otpEmailEditMsg, data.message, 'error');
      return;
    }

    otpEmailEdit.classList.add('hidden');
    otpForm.classList.remove('hidden');
    showMsg(otpMsg, data.message, 'success');
    otpTimer.start();
    return;
  }

  setLoading(updateOtpEmailBtn, true, 'Sending code…');

  let data;
  try {
    ({ data } = await postJson('/api/auth/signup/change-email', {
      currentEmail: pendingEmail,
      newEmail,
    }));
  } finally {
    setLoading(updateOtpEmailBtn, false);
  }

  if (!data.success) {
    showMsg(otpEmailEditMsg, data.message, 'error');
    return;
  }

  pendingEmail = data.email || newEmail;
  sessionStorage.setItem(signupEmailStorageKey, pendingEmail);
  otpEmailAddress.textContent = pendingEmail;
  otpEmailInput.value = pendingEmail;
  otpEmailEdit.classList.add('hidden');
  otpForm.classList.remove('hidden');
  document.getElementById('otpCode').value = '';
  clearMsg(otpEmailEditMsg);
  showMsg(otpMsg, data.message, 'success');
  otpTimer.start();
});

otpForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitBtn = document.getElementById('otpSubmit');
  setLoading(submitBtn, true, 'Verifying…');

  let data;
  try {
    ({ data } = await postJson('/api/auth/signup/verify-otp', {
      email: pendingEmail,
      purpose: 'signup',
      code: document.getElementById('otpCode').value.trim(),
    }));
  } finally {
    setLoading(submitBtn, false);
  }

  if (!data.success) {
    showMsg(otpMsg, data.message, 'error');
    return;
  }

  sessionStorage.removeItem(signupEmailStorageKey);
  showMsg(otpMsg, `${data.message} Redirecting to your dashboard…`, 'success');
  setTimeout(() => (window.location.href = '/dashboard.html'), 1000);
});
