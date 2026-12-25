const signupForm = document.getElementById('signupForm');
const signupMsg = document.getElementById('signupMsg');
const passwordInput = document.getElementById('password');
const confirmPasswordInput = document.getElementById('confirmPassword');
const passwordMsg = document.getElementById('passwordMsg');
const confirmPasswordMsg = document.getElementById('confirmPasswordMsg');

function clearMsg(element) {
  element.textContent = '';
  element.className = 'msg';
}

function clearPasswordMsgs() {
  passwordMsg.textContent = '';
  passwordMsg.className = 'msg';
  clearMsg(confirmPasswordMsg);
}

passwordInput.addEventListener('input', clearPasswordMsgs);
confirmPasswordInput.addEventListener('input', () => clearMsg(confirmPasswordMsg));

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

signupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById('signupSubmit');
  setLoading(submitBtn, true, 'Creating account…');

  const payload = {
    username: document.getElementById('username').value.trim(),
    email: document.getElementById('email').value.trim(),
    password: document.getElementById('password').value,
    confirmPassword: document.getElementById('confirmPassword').value,
  };

  let data;
  try {
    ({ data } = await postJson('/api/auth/signup/start', payload));
  } finally {
    setLoading(submitBtn, false);
  }

  if (!data.success) {
    const errors = Array.isArray(data.errors) ? data.errors : [];
    const passwordError = errors.find((error) =>
      error.field === 'password'
    );
    const confirmPasswordError = errors.find((error) => error.field === 'confirmPassword');
    const otherError = errors.find((error) =>
      !['password', 'confirmPassword'].includes(error.field)
    );

    if (passwordError) {
      showMsg(passwordMsg, passwordError.message, 'error');
    } else {
      clearMsg(passwordMsg);
    }

    if (confirmPasswordError) {
      showMsg(confirmPasswordMsg, confirmPasswordError.message, 'error');
    } else {
      clearMsg(confirmPasswordMsg);
    }

    if (otherError) {
      showMsg(signupMsg, otherError.message, 'error');
    } else if (errors.length) {
      clearMsg(signupMsg);
    } else {
      showMsg(signupMsg, data.message, 'error');
    }
    return;
  }

  sessionStorage.setItem('pendingSignupEmail', data.email || payload.email);
  window.location.href = '/verify-email.html';
});
