import { api } from './api.js';

const $ = (id) => document.getElementById(id);
let pinBuffer = '';
let enviando = false;

function renderDots() {
  const dots = $('pin-dots').children;
  for (let i = 0; i < dots.length; i++) {
    dots[i].classList.toggle('filled', i < pinBuffer.length);
  }
}

async function intentarLogin() {
  if (enviando) return;
  enviando = true;
  const pin = pinBuffer;
  $('pin-error').textContent = '';
  try {
    await api.login(pin);
    window.location.replace('/');
  } catch (e) {
    pinBuffer = '';
    renderDots();
    $('pin-error').textContent = e.message;
    const dots = $('pin-dots');
    dots.classList.remove('shake');
    void dots.offsetWidth;
    dots.classList.add('shake');
  } finally {
    enviando = false;
  }
}

function agregarDigito(d) {
  if (enviando || pinBuffer.length >= 4) return;
  pinBuffer += d;
  renderDots();
  if (pinBuffer.length === 4) intentarLogin();
}

document.querySelectorAll('[data-digit]').forEach((btn) => {
  btn.onclick = () => agregarDigito(btn.dataset.digit);
});
$('pin-clear').onclick = () => { pinBuffer = ''; renderDots(); $('pin-error').textContent = ''; };
$('pin-back').onclick = () => { pinBuffer = pinBuffer.slice(0, -1); renderDots(); };

window.addEventListener('keydown', (e) => {
  if (/^\d$/.test(e.key)) agregarDigito(e.key);
  else if (e.key === 'Backspace') { pinBuffer = pinBuffer.slice(0, -1); renderDots(); }
});
