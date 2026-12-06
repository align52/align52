import { minutes } from './minutes.js';

stage('Timeline module started');
const slider = document.querySelector('#span'),
  bar = document.querySelector('#bar');
const ctx = document.querySelector('#chart').getContext('2d');
const reading = document.querySelector('#reading'),
  status = document.querySelector('#status');
const draw = (event) => {
  const value = Number(slider.value);
  requestAnimationFrame(() => {
    ctx.clearRect(0, 0, 640, 28);
    ctx.fillStyle = ink;
    for (let n = 0; n < value; n++) ctx.fillRect(n * 6, 8 + (n % 3) * 3, 3, 20);
    bar.style.width = value + '%';
    reading.textContent = minutes(value) + ' (live)';
    if (event) parent.postMessage({pageFixture: {stage: 'Slider redrawn', value, visibility: document.visibilityState,
      trusted: event.isTrusted,
      reading: reading.textContent, width: bar.getBoundingClientRect().width,
      track: bar.parentElement.getBoundingClientRect().width,
      pixel: value === 0 ? null : [...ctx.getImageData((value - 1) * 6, 18, 1, 1).data],
      nextPixel: [...ctx.getImageData(value * 6, 18, 1, 1).data]}}, '*');
  });
};
slider.addEventListener('input', draw);
draw();

async function checks() {
  stage('First animation frame');
  const refusals = await checkRefusals();
  const timer = await new Promise((resolve) => setTimeout(() => resolve(true), 0));
  const canvas = ctx.getImageData(1, 18, 1, 1).data[3] === 255;
  stage('Timer fired');
  const report = {
    ...refusals,
    inline: globalThis.tideFixture === 'page',
    timer,
    canvas,
    layout: bar.getBoundingClientRect().width > 0,
    module:
      (await import('./minutes.js')).minutes === minutes &&
      (await import('./' + slider.dataset.module)).minutes(2) === '2 minutes',
    otherPage: await refused(() => import('./other-page.js')),
  };
  const failed = Object.keys(report).filter((key) => !report[key]);
  status.dataset.report = JSON.stringify(report);
  status.textContent = failed.length
    ? 'Failed: ' + failed.join(', ')
    : 'Timer and canvas ready';
  // The native fixture clicks the centre of the slider in its own WKWebView.
  const { x, y, width, height } = slider.getBoundingClientRect();
  parent.postMessage({ pageFixture: { ...report, slider: { x: x + width / 2, y: y + height / 2 } } }, '*');
}
requestAnimationFrame(() => {
  void checks();
});
