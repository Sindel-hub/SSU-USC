
import { sendPasswordResetEmail } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js';
import { auth } from '../../firebase/firebase-config.js';

const form = document.getElementById('studentPasswordRecovery');
const notice = document.getElementById('studentRecoveryStatus');
const address = form.elements.namedItem('email');
const button = form.querySelector('button');

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  notice.textContent = '';
  notice.dataset.error = 'false';
  const sent = 'If this address has an account, you will receive a password reset link.';
  try {
    await sendPasswordResetEmail(auth, address.value.trim(), {
      url: new URL('../index.html', import.meta.url).href
    });
    notice.textContent = sent;
  } catch (error) {
    if (error.code === 'auth/user-not-found') notice.textContent = sent;
    else {
      notice.dataset.error = 'true';
      notice.textContent = 'The reset request could not be sent right now. Please try again.';
    }
  } finally {
    button.disabled = false;
  }
});
