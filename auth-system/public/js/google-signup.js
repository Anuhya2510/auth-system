const googleSignupForm = document.getElementById('googleSignupForm');
const googleEmailInput = document.getElementById('googleEmail');
const googleUsernameInput = document.getElementById('googleUsername');
const googleSignupContextMsg = document.getElementById('googleSignupContextMsg');
const googleSignupMsg = document.getElementById('googleSignupMsg');
const googleSignupSubmit = document.getElementById('googleSignupSubmit');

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

async function loadGoogleSignupContext() {
  const { data } = await postJson('/api/auth/google/signup/context');
  if (!data.success) {
    showMsg(googleSignupContextMsg, data.message, 'error');
    return;
  }

  googleEmailInput.value = data.email;
  googleSignupForm.classList.remove('hidden');
}

googleSignupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoading(googleSignupSubmit, true, 'Sending code…');

  let data;
  try {
    ({ data } = await postJson('/api/auth/google/signup/start', {
      username: googleUsernameInput.value.trim(),
    }));
  } finally {
    setLoading(googleSignupSubmit, false);
  }

  if (!data.success) {
    showMsg(googleSignupMsg, data.message, 'error');
    return;
  }

  sessionStorage.setItem('pendingSignupEmail', data.email || googleEmailInput.value);
  window.location.href = '/verify-email.html';
});

loadGoogleSignupContext();
