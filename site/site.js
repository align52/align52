// All product exhibits are still. Scrolling the desktop identity requests a shader frame; the install bar's dither is dither.js.
(function () {
  'use strict';
  const get = id => document.getElementById(id);
  const line = get('line');
  const main = get('primary-download');
  const other = get('other-download');
  if (document.documentElement.classList.contains('windows')) {
    const mac = main.href;
    main.href = other.href;
    main.textContent = 'Download for Windows';
    get('platform-detail').textContent = 'Windows x64';
    other.href = mac;
    other.textContent = 'macOS on Apple silicon';
    line.textContent = 'irm https://align52.com/install.ps1 | iex';
  }
  const copy = document.querySelector('.copy');
  let reset;
  copy.addEventListener('click', async () => {
    let label = 'Copied';
    try { await navigator.clipboard.writeText(line.textContent); }
    catch {
      const range = document.createRange(); range.selectNodeContents(line);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      label = 'Selected';
    }
    copy.firstElementChild.textContent = label;
    get('said').textContent = label + ' install command';
    clearTimeout(reset);
    reset = setTimeout(() => { copy.firstElementChild.textContent = 'Copy'; get('said').textContent = ''; }, 2400);
  });

  const controls = document.querySelector('.pane-switch');
  function choose(id) {
    for (const button of controls.querySelectorAll('button')) {
      const active = button.dataset.example === id;
      button.setAttribute('aria-pressed',String(active));
      get(button.dataset.example).hidden = !active;
    }
  }
  for (const button of controls.querySelectorAll('button')) button.addEventListener('click', () => choose(button.dataset.example));
  choose('page-example'); controls.hidden = false;

  // Jump directly to the install controls at the resting pose.
  document.querySelector('.top .key').addEventListener('click', event => {
    event.preventDefault();
    scrollTo({top:0, behavior:'instant'});
    (main.offsetParent ? main : get('send-link')).focus({preventScroll:true});
  });
})();
