// The workspace prepares strings and bytes. Only the closed child creates a
// browsing context for the result. A detached document has no loader or window.
import { pageDocument, pageGround } from './document.ts';
import { parse } from 'es-module-lexer/js';
import { companionName, rasterURL } from './display.ts';

const policy =
  "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const localName = (s: string) => s.replace(/^\.\//, '');
const moduleKey = (name: string) => 'page-file/' + encodeURIComponent(name);

function dataURL(type: string, text: string) {
  const bytes = encoder.encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return 'data:' + type + ';base64,' + btoa(binary);
}

// Module data URLs have no directory. Map imports to stable bare specifiers
// before building the import map, so cycles and re-exports retain ES semantics.
function imports(source: string, files: Set<string>) {
  let result = source;
  const [references] = parse(source);
  for (const ref of [...references].reverse()) {
    if (ref.n !== undefined && files.has(localName(ref.n))) {
      const key = moduleKey(localName(ref.n));
      result = result.slice(0, ref.s) + (ref.d === -1 ? key : JSON.stringify(key)) + result.slice(ref.e);
    } else if (ref.d >= 0 && ref.n === undefined) {
      // Preserve runtime evaluation, options and rejection of unknown names.
      result =
        result.slice(0, ref.s) +
        'globalThis.__pageSpecifier(' +
        result.slice(ref.s, ref.e) +
        ')' +
        result.slice(ref.e);
    }
  }
  return result;
}

export async function liveDocument(
  markup: string,
  names: string[],
  read: (name: string) => Promise<Uint8Array>,
) {
  const doc = pageDocument(markup);
  const head = doc.head;
  const modules = new Set(names.filter((name) => /\.(?:[cm]?js)$/i.test(name)));
  const scripts = [...doc.querySelectorAll('script')].map((element) => {
    const attr = element.namespaceURI === 'http://www.w3.org/2000/svg' ? 'href' : 'src';
    return { element, attr, src: element.getAttribute(attr), type: element.getAttribute('type') ?? '' };
  });
  for (const { src, type } of scripts) {
    const name = localName(src ?? '');
    if (type === 'module' && names.includes(name)) modules.add(name);
  }
  const sources = new Map<string, string>();
  for (const name of modules) sources.set(name, decoder.decode(await read(name)));
  const map: Record<string, string> = Object.create(null);
  for (const [name, text] of sources) {
    map[moduleKey(name)] = dataURL('text/javascript', imports(text, modules));
  }
  for (const { element, attr, src, type } of scripts) {
    if (src !== null) {
      const name = localName(src);
      if (!names.includes(name)) continue;
      const url =
        type === 'module'
          ? map[moduleKey(name)]!
          : dataURL(
              'text/javascript',
              imports(sources.get(name) ?? decoder.decode(await read(name)), modules),
            );
      element.setAttribute(attr, url);
    } else if (type === 'module' || !type || /^(text|application)\/javascript$/i.test(type)) {
      // Keep blocking classic scripts inline, including document.currentScript.
      element.textContent = imports(element.textContent ?? '', modules);
    }
  }
  for (const node of doc.querySelectorAll('link[rel~="stylesheet"][href], img[src]')) {
    const attr = node.localName === 'link' ? 'href' : 'src';
    const name = companionName(attr, node.getAttribute(attr), names);
    if (!name) continue;
    const bytes = await read(name);
    const url =
      node.localName === 'link' ? dataURL('text/css', decoder.decode(bytes)) : rasterURL(name, bytes);
    if (url) node.setAttribute(attr, url);
  }
  const csp = doc.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = policy;
  const mapping = doc.createElement('script');
  mapping.type = 'importmap';
  mapping.textContent = JSON.stringify({ imports: map }).replaceAll('<', '\\u003c');
  const first = doc.createElement('script');
  // Opaque origins deny storage. Peer connections use a separate transport
  // from Fetch and need their own gate. Keep file chooser UI outside the page.
  first.textContent = `(() => {
    for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer','WebTransport','showOpenFilePicker','showDirectoryPicker','showSaveFilePicker']) {
      Object.defineProperty(globalThis,key,{value:undefined,writable:false,configurable:false});
    }
    const names=new Set(${JSON.stringify([...modules]).replaceAll('<', '\\u003c')});
    Object.defineProperty(globalThis,'__pageSpecifier',{value:s=>{
      const value=String(s),name=value.replace(/^\\.\\//,'');
      return names.has(name)?'page-file/'+encodeURIComponent(name):value;
    }});
    const picker=HTMLInputElement.prototype.showPicker;
    if(picker) Object.defineProperty(HTMLInputElement.prototype,'showPicker',{value:function(){
      if(this.type==='file')throw new DOMException('File selection unavailable','SecurityError');
      return picker.call(this);
    },configurable:false,writable:false});
    addEventListener('paste',event=>{
      if([...event.clipboardData.items].some(item=>item.kind==='file')){
        event.preventDefault();event.stopImmediatePropagation();
      }
    },true);
    addEventListener('click',event=>{if(event.composedPath().some(el=>el instanceof HTMLInputElement && el.type==='file'))event.preventDefault()},true);
  })();`;
  head.prepend(csp, pageGround(doc), first, mapping);
  return '<!doctype html>' + doc.documentElement.outerHTML;
}
