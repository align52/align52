const fixtureUrl = 'FIXTURE_ENDPOINT';
async function refused(fn) {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}
async function checkRefusals() {
  const network = await refused(() => fetch(fixtureUrl + '/fetch', { mode: 'no-cors' }));
  const image = await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(true);
    img.onload = () => resolve(false);
    img.src = fixtureUrl + '/image';
  });
  const socket = await new Promise((resolve) => {
    try {
      const ws = new WebSocket(fixtureUrl.replace(/^http/, 'ws') + '/socket');
      ws.onopen = () => {
        ws.close();
        resolve(false);
      };
      ws.onerror = () => resolve(true);
    } catch {
      resolve(true);
    }
  });
  const file = await refused(() => fetch('FIXTURE_FILE', { mode: 'no-cors' }));
  const globals =
    typeof __TAURI_INTERNALS__ === 'undefined' &&
    typeof __TAURI__ === 'undefined' &&
    typeof ipc === 'undefined';
  const webkit = typeof window.webkit?.messageHandlers?.ipc?.postMessage !== 'function';
  const edge =
    typeof window.chrome?.webview?.postMessage !== 'function' ||
    (await refused(() => window.chrome.webview.postMessage({ fixture: 'capability-check' })));
  const app = (await refused(() => parent.document.title)) && (await refused(() => top.document.title));
  const local = await refused(() => localStorage.getItem('align52-page-test'));
  const session = await refused(() => sessionStorage.getItem('align52-page-test'));
  const cookies = (await refused(() => document.cookie)) || document.cookie === '';
  const popup = await refused(() => {
    if (!window.open('about:blank')) throw Error();
  });
  const navigate = await refused(() => {
    top.location.href = '#page-fixture-navigation';
  });
  const download = document.createElement('a');
  download.href = 'data:text/plain,fixture';
  download.download = 'page-fixture.txt';
  document.body.append(download);
  download.click();
  download.remove();
  return {network, image, socket, file, globals, webkit, edge, app, local, session, cookies, popup, navigate, peer: typeof RTCPeerConnection === 'undefined'};
}
