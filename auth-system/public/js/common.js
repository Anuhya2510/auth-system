// Wires up every button.toggle-visibility on the page to show/hide its target input.
function initPasswordToggles() {
  document.querySelectorAll('.toggle-visibility').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const isHidden = target.type === 'password';
      target.type = isHidden ? 'text' : 'password';
      btn.textContent = isHidden ? 'Hide' : 'Show';
      btn.setAttribute('aria-label', `${isHidden ? 'Hide' : 'Show'} password`);
      btn.setAttribute('aria-pressed', String(!isHidden));
    });
  });
}

// Returns { score: 0-4, label, color } for a password.
function scorePassword(password) {
  const criteria = {
    length: password.length >= 8,
    case: /[a-z]/.test(password) && /[A-Z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
  const score = Object.values(criteria).filter(Boolean).length;

  const levels = [
    { label: 'Enter a password', color: '#e2e4ea' },
    { label: 'Weak', color: '#dc2626' },
    { label: 'Fair', color: '#f59e0b' },
    { label: 'Good', color: '#eab308' },
    { label: 'Strong', color: '#16a34a' },
  ];

  return { score, criteria, ...levels[score] };
}

function initPasswordStrengthMeter(inputId, meterId, labelId, rulesId) {
  const input = document.getElementById(inputId);
  const indicator = document.getElementById(meterId);
  const label = document.getElementById(labelId);
  const segments = indicator ? indicator.querySelectorAll('.auth-strength-segment') : [];
  const fill = segments.length ? null : indicator;
  const rules = document.getElementById(rulesId);

  if (!input || !indicator || !label || (!segments.length && !fill)) return;

  input.addEventListener('input', () => {
    const { score, label: text, color, criteria } = scorePassword(input.value);

    if (segments.length) {
      segments.forEach((segment, index) => {
        segment.style.background = index < score ? color : '';
      });
    } else {
      fill.style.width = `${(score / 4) * 100}%`;
      fill.style.background = color;
    }

    if (rules) {
      rules.querySelectorAll('[data-password-rule]').forEach((rule) => {
        rule.classList.toggle('is-met', criteria[rule.dataset.passwordRule]);
      });
    }

    if (indicator.getAttribute('role') === 'meter') {
      indicator.setAttribute('aria-valuenow', String(score));
      indicator.setAttribute('aria-valuetext', text);
    }
    label.textContent = text;
  });
}

function showMsg(el, message, type) {
  el.textContent = message;
  el.className = `msg ${type}`;
}

// Manages the "resend code" cooldown countdown.
function createOtpTimer({ timerEl, resendBtn, seconds, onResend }) {
  let remaining = seconds;
  let intervalId = null;

  function tick() {
    if (remaining <= 0) {
      clearInterval(intervalId);
      timerEl.textContent = '';
      resendBtn.disabled = false;
      return;
    }

    timerEl.textContent = `Resend available in ${remaining}s`;
    remaining--;
  }

  function start(newSeconds) {
    remaining = newSeconds != null ? newSeconds : seconds;
    resendBtn.disabled = true;

    clearInterval(intervalId);

    tick();
    intervalId = setInterval(tick, 1000);
  }

  resendBtn.addEventListener('click', async () => {
    if (resendBtn.disabled) return;
    await onResend();
  });

  return { start };
}

// Single-host deployment: use the same origin on localhost and on Render.
const API_BASE_URL = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ? ''
  : window.location.origin;

async function postJson(url, body) {
  try {
    const res = await fetch(`${API_BASE_URL}${url}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify(body || {}),
    });

    let data;

    try {
      data = await res.json();
    } catch {
      data = {
        success: false,
        message: 'Unexpected server response.',
      };
    }

    return {
      ok: res.ok,
      status: res.status,
      data,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      data: {
        success: false,
        message: 'Unable to reach the server. Please try again.',
      },
    };
  }
}

document.addEventListener('DOMContentLoaded', initPasswordToggles);
