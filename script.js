// Lean rewrite: vanilla JS, zero dependencies.
// Live BTC price from Binance spot stream, multi-currency via exchangerate-api,
// wake-lock via the native Screen Wake Lock API.

const WS_URL = 'wss://stream.binance.com:9443/ws/btcusdt@trade';
const EXCHANGE_RATE_API = 'https://api.exchangerate-api.com/v4/latest/';
const RATE_CACHE_MS = 12 * 60 * 60 * 1000; // 12 hours
const REFRESH_SECS = 3;
const RECONNECT_MS = 10000;
const CURRENCIES = ['AUD', 'USD', 'EUR', 'GBP', 'JPY', 'NZD'];
// Zero-width non-joiner, used as a blank digit placeholder.
// Must be the actual character (not the "&#8205;" entity) so it stays
// invisible whether inserted via innerHTML or textContent.
const BlankChar = '\u200D';

// Profile factor: "#123" in the URL scales the price and drops decimals.
let profileFactor = null;
let digitsPrecision = 2;
const hashFactor = parseFloat(window.location.hash.substr(1));
if (Number.isFinite(hashFactor)) {
  profileFactor = hashFactor;
  digitsPrecision = 0;
}

let lastTradePrice = 0;   // raw USD price from the websocket
let shownPriceStr = '';   // last rendered price string ('' until first render)
let selectedCurrency = localStorage.getItem('selectedCurrency') || 'AUD';
let wakeLock = null;

const $ = (id) => document.getElementById(id);

window.onload = function () {
  buildSelector();
  $('currency-label').textContent = selectedCurrency;

  // Tap support for the currency dropdown (touch devices have no hover).
  const settingsIcon = $('settings-icon');
  settingsIcon.addEventListener('click', (e) => {
    e.stopPropagation(); // don't let the same tap trigger the outside-close handler
    settingsIcon.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (!settingsIcon.contains(e.target)) settingsIcon.classList.remove('open');
  });

  connectWebsocket();
  refreshExchangeRate();
  setInterval(refreshPrice, REFRESH_SECS * 1000);
};

// --- websocket -----------------------------------------------------------

function connectWebsocket() {
  const ws = new WebSocket(WS_URL);

  ws.onopen = function () {
    $('reconnecting').classList.add('hidden');
  };

  ws.onmessage = function (event) {
    try {
      // Stash the trade price only; rendering happens on the 3s tick below,
      // so sub-second fluctuations don't distract from the main price.
      // The very first paint is the exception: show it immediately.
      lastTradePrice = parseFloat(JSON.parse(event.data).p);
      if (!shownPriceStr) refreshPrice();
    } catch (e) {
      console.log(event.data, e);
    }
  };

  ws.onclose = function (e) {
    $('reconnecting').classList.remove('hidden');
    console.log('Socket closed. Reconnecting in 10s.', e.reason);
    setTimeout(connectWebsocket, RECONNECT_MS);
  };

  ws.onerror = function (err) {
    console.error('Socket error: ', err.message, '— closing socket');
    ws.close();
  };
}

// --- price ---------------------------------------------------------------

function refreshPrice() {
  const rate = cachedRate(selectedCurrency);
  if (!lastTradePrice || !rate) return;

  let price = lastTradePrice * rate;
  if (profileFactor !== null) price *= profileFactor;

  const newValue = price.toFixed(digitsPrecision);
  if (newValue === shownPriceStr) return;

  if (!shownPriceStr) {
    // First render: show the price plainly, no animation, no diff arrows.
    $('loading').classList.add('hidden');
    $('price-wrap').classList.remove('hidden');
    $('animatedPrice').textContent = newValue;
  } else {
    renderUpdatedPrice(newValue, shownPriceStr);
    renderDiff(newValue, shownPriceStr);
  }
  shownPriceStr = newValue;
  fitPrice();
}

// Shrink the price font until its digits fit the viewport width, so every
// currency (different digit counts) fills but never overflows the screen.
function fitPrice() {
  const wrap = $('price-wrap');
  const el = $('animatedPrice');
  if (!shownPriceStr || !wrap.clientWidth) return;

  el.style.fontSize = ''; // start from the CSS-defined fluid size
  let size = parseFloat(getComputedStyle(el).fontSize);
  while (el.scrollWidth > wrap.clientWidth && size > 12) {
    size *= 0.95;
    el.style.fontSize = size + 'px';
  }
}

function renderUpdatedPrice(strNewValue, strOldValue) {
  const diff = (parseFloat(strNewValue) - parseFloat(strOldValue)).toFixed(digitsPrecision);
  if (parseFloat(diff) === 0) return;

  let html = '';
  let isUp = parseFloat(diff) > 0;
  let digitsLengthChanged = false;
  if (strNewValue.length !== strOldValue.length) {
    digitsLengthChanged = true;
    if (strNewValue.length > strOldValue.length) strOldValue = '0' + strOldValue;
    else strNewValue = '0' + strNewValue;
  }
  const firstDiffIndex = getFirstDiffIndex(strNewValue, strOldValue);
  for (let i = 0; i < strNewValue.length; i++) {
    if (i === 0 && digitsLengthChanged) {
      html += isUp
        ? `<span class='pump' data-link='${strNewValue.charAt(0)}'>${BlankChar}</span>`
        : `<span class='dump' data-link='${BlankChar}'>${strOldValue.charAt(0)}</span>`;
    } else if (i < firstDiffIndex || strNewValue.charAt(i) === '.' || strOldValue.charAt(i) === strNewValue.charAt(i)) {
      html += `<span>${strNewValue.charAt(i)}</span>`;
    } else {
      const cls = isUp ? 'pump' : 'dump';
      html += `<span class='${cls}' data-link='${strNewValue.charAt(i)}'>${strOldValue.charAt(i)}</span>`;
    }
  }
  $('animatedPrice').innerHTML = html;

  document.querySelectorAll('#animatedPrice .pump, #animatedPrice .dump').forEach(flipDigit);
}

// Fade a changed digit out, swap its character/color, fade back in
// (replaces the old jQuery fadeOut/fadeIn with the Web Animations API).
function flipDigit(span) {
  const out = span.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
  out.onfinish = () => {
    // The fade-in needs its own forwards fill, otherwise the fade-out's
    // pinned opacity:0 re-applies when the fade-in ends and the digit goes blank.
    span.textContent = span.dataset.link;
    span.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, fill: 'forwards' });
  };
}

function renderDiff(strNewValue, strOldValue) {
  const diff = (parseFloat(strNewValue) - parseFloat(strOldValue)).toFixed(digitsPrecision);
  if (parseFloat(diff) === 0) return;
  const isUp = parseFloat(diff) > 0;
  $('diffUp').textContent = isUp ? '+' + diff : BlankChar;
  $('diffDown').textContent = isUp ? BlankChar : diff;
}

function getFirstDiffIndex(n, o) {
  let i = 0;
  if (n === o) return -1;
  while (n[i] === o[i]) i++;
  return i;
}

// --- currency ------------------------------------------------------------

function buildSelector() {
  const sel = $('currency-selector');
  CURRENCIES.forEach((cur) => {
    const opt = document.createElement('div');
    opt.className = 'currency-option' + (cur === selectedCurrency ? ' active' : '');
    opt.textContent = cur;
    opt.addEventListener('click', () => selectCurrency(cur));
    sel.appendChild(opt);
  });
}

function selectCurrency(cur) {
  selectedCurrency = cur;
  localStorage.setItem('selectedCurrency', cur);
  $('currency-label').textContent = cur;
  document.querySelectorAll('.currency-option').forEach((o) => {
    o.classList.toggle('active', o.textContent === cur);
  });
  $('settings-icon').classList.remove('open'); // selection made: close the dropdown
  // Re-baseline: forget the price rendered in the previous currency so the
  // next render is a plain swap — no animation or diff arrows implying a
  // price move when only the unit changed.
  shownPriceStr = '';
  refreshExchangeRate();
}

function cachedRate(cur) {
  try {
    const d = JSON.parse(localStorage.getItem('exchangeRate_' + cur));
    if (d && d.rate) return d.rate;
  } catch (e) { /* corrupted cache entry */ }
  return null;
}

function refreshExchangeRate() {
  const key = 'exchangeRate_' + selectedCurrency;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(key)); } catch (e) { /* ignore */ }

  if (cached && Date.now() - cached.timestamp < RATE_CACHE_MS) {
    refreshPrice();
    return;
  }

  fetch(EXCHANGE_RATE_API + 'USD') // always USD as base; convert from there
    .then((r) => r.json())
    .then((data) => {
      if (data && data.rates && data.rates[selectedCurrency]) {
        localStorage.setItem(key, JSON.stringify({
          rate: data.rates[selectedCurrency],
          timestamp: Date.now(),
        }));
        refreshPrice(); // update as soon as the fresh rate arrives
      }
    })
    .catch((err) => console.error('Error fetching exchange rate:', err));
}

// --- wake lock (native Screen Wake Lock API, replaces NoSleep.js) ---------

async function acquireWakeLock() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch (e) { /* unsupported browser or permission denied */ }
}

document.addEventListener('click', () => acquireWakeLock(), { once: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') acquireWakeLock();
});

// Re-fit when the device is rotated or resized; fonts loading also change metrics.
window.addEventListener('resize', fitPrice);
document.fonts?.ready.then(fitPrice);

// --- helpers --------------------------------------------------------------

function isBlank(str) {
  return !str || /^\s*$/.test(str);
}
