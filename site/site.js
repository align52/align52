(function () {
  'use strict';
  const get = id => document.getElementById(id);
  const line = get('line');
  const main = get('primary-download');
  const root = document.documentElement;
  const menus = document.querySelectorAll('.alternates');
  const systems = get('systems');
  const variants = {
    mac: ['Download for macOS', get('platform-detail').textContent, line.textContent],
    windows: ['Download for Windows', 'Windows x64, PowerShell', 'irm https://align52.com/install.ps1 | iex'],
    linux: ['Linux source', 'Build instructions in the README', ''],
  };
  function expand(active) {
    for (const menu of menus) {
      menu.querySelector('button').setAttribute('aria-expanded', String(menu === active));
      menu.querySelector('.systems').hidden = menu !== active;
    }
  }
  function select(system) {
    const [label,detail,command] = variants[system];
    const target = systems.querySelector('[data-for="'+system+'"]');
    root.dataset.system = system;
    for (const link of document.querySelectorAll('.systems a')) link.hidden = link.dataset.for === system;
    for (const key of [main,get('end-download')]) {
      key.href = target.href;
      (key.querySelector('.label') ?? key).textContent = label;
    }
    get('platform-detail').textContent = detail;
    for (const code of [line,get('end-line')]) {
      code.textContent = command;
      delete code.nextElementSibling.dataset.status;
    }
    expand();
    root.classList.add('installed-variant');
  }
  for (const menu of menus) {
    const toggle = menu.querySelector('button');
    toggle.addEventListener('click', () => expand(menu.querySelector('.systems').hidden ? menu : null));
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        expand();
        toggle.focus({preventScroll:true});
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        expand(menu);
        const links = [...menu.querySelectorAll('.systems a:not([hidden])')], at = links.indexOf(document.activeElement), step = event.key === 'ArrowDown' ? 1 : -1;
        links[at < 0 ? (step > 0 ? 0 : links.length - 1) : (at + step + links.length) % links.length].focus({preventScroll:true});
      }
    });
    for (const link of menu.querySelectorAll('[data-for]')) link.addEventListener('click', event => {
      event.preventDefault();
      select(link.dataset.for);
      menu.previousElementSibling.focus({preventScroll:true});
    });
  }
  for (const type of ['click','focusin']) document.addEventListener(type, event => {
    if (!event.target.closest('.alternates')) expand();
  });
  select(root.dataset.system);
  for (const copy of document.querySelectorAll('.copy')) {
    const line = copy.previousElementSibling;
    copy.hidden = false;
    let reset;
    copy.addEventListener('click', async () => {
      let label = 'Copied';
      try { await navigator.clipboard.writeText(line.textContent); }
      catch {
        const range = document.createRange(); range.selectNodeContents(line);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        label = 'Selected';
      }
      copy.dataset.status = label;
      get('said').textContent = label + ' install command';
      clearTimeout(reset);
      reset = setTimeout(() => { delete copy.dataset.status; get('said').textContent = ''; }, 1600);
    });
  }

  // Jump directly to the install controls at the resting pose.
  document.querySelector('.top .key').addEventListener('click', event => {
    event.preventDefault();
    scrollTo({top:0, behavior:'instant'});
    main.focus({preventScroll:true});
  });
})();
