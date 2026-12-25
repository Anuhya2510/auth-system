async function loadDashboard() {
  try {
    const response = await fetch('/api/me', { credentials: 'include' });
    if (!response.ok) {
      window.location.replace('/login.html');
      return;
    }

    const { user, authMethod } = await response.json();
    if (!user) {
      window.location.replace('/login.html');
      return;
    }

    document.getElementById('headerUsername').textContent = user.username;
    document.getElementById('welcomeUsername').textContent = user.username;
    document.getElementById('accountUsername').textContent = user.username;
    document.getElementById('accountEmail').textContent = user.email;
    document.getElementById('authMethod').textContent =
      authMethod === 'google' ? 'Google' : 'Email and password';
    const profilePicture = document.getElementById('profilePicture');
    profilePicture.alt = `${user.username} profile picture`;
    profilePicture.onerror = () => {
      profilePicture.onerror = null;
      profilePicture.src = '/photo.jpeg';
    };
    if (user.profile_picture_url) profilePicture.src = user.profile_picture_url;
    document.body.classList.remove('auth-pending');
  } catch {
    window.location.replace('/login.html');
  }
}

document.getElementById('logoutButton').addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
  } finally {
    window.location.replace('/login.html');
  }
});

loadDashboard();