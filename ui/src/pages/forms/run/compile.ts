// Compilation is data-in, data-out. Only the caller's closed live frame
// executes this document. Neither the app realm nor an agent evaluates it.
import { transform } from 'sucrase';

export function compileComponent(file: string, source: string): string {
  // A named JSX piece can be a single projected element.
  const input = source.trimStart().startsWith('<') ? 'export default ' + source : source;
  return transform(input, {
    filePath: file, transforms: /\.tsx$/i.test(file) ? ['typescript', 'jsx', 'imports'] : ['jsx', 'imports'],
    jsxRuntime: 'classic', production: true, preserveDynamicImport: false,
  }).code;
}

export function reactDocument(compiled: string, react: string, dom: string, tokens = ''): string {
  const script = (code: string) => '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>';
  return '<!doctype html><meta charset="utf-8"><style>' + tokens + 'html,body{margin:0;background:var(--bg);color:var(--fg);font:var(--f-text);color-scheme:dark}</style><div id="root"></div>' + script(react) + script(dom) + script(`
    (() => {
      let previous,scheduled=false;
      const send=(kind,value)=>{
        if(previous===value)return;
        if(new TextEncoder().encode(value).length>65536){kind='error';value='Preview exceeds 64 KiB.';}
        previous=value;parent.postMessage({kind,value},'*');
      };
      addEventListener('error',e=>send('error',e.message||'Preview failed.'));
      addEventListener('unhandledrejection',e=>send('error',String(e.reason)));
      const root=document.getElementById('root');
      const snapshot=()=>{
        if(scheduled)return;
        scheduled=true;
        setTimeout(()=>{scheduled=false;send('snapshot',root.outerHTML)},0);
      };
      new MutationObserver(snapshot).observe(root,{childList:true,subtree:true,characterData:true,attributes:true});
      const module = { exports: {} };
      const require = (name) => {
        if (name === 'react') return React;
        if (name === 'react-dom' || name === 'react-dom/client') return ReactDOM;
        throw Error('This single-file preview cannot import ' + name + '.');
      };
      (function(require, module, exports) {\n${compiled}\n})(require, module, module.exports);
      const component = module.exports.default ?? module.exports.App ?? module.exports;
      if (typeof component === 'function' || component?.$$typeof) {
        ReactDOM.createRoot(document.getElementById('root')).render(
          React.isValidElement(component) ? component : React.createElement(component));
      }
    })();
  `);
}
