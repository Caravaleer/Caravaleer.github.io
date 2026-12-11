/* ============================================================
   CONTACT — compose an email from the form
   GitHub Pages has no server to receive form posts, so the form
   opens the visitor's email app with the message pre-filled.
   ============================================================ */
const CONTACT_EMAIL = 'abhimanyudutta001@gmail.com';

export function initContactForm() {
  const form = document.querySelector('.contact-form');
  if (!form) return;

  const status = document.createElement('p');
  status.className = 'contact-form-status';
  status.setAttribute('role', 'status');
  status.style.cssText = 'margin-top:0.75rem;font-size:0.85rem;opacity:0.75';
  form.appendChild(status);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;

    const name = form.elements.name.value.trim();
    const email = form.elements.email.value.trim();
    const message = form.elements.message.value.trim();

    const subject = `Portfolio contact from ${name}`;
    const body = `${message}\n\n— ${name} (${email})`;
    window.location.href =
      `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

    status.innerHTML =
      `Opening your email app… If nothing happens, email me directly at ` +
      `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.`;
  });
}
