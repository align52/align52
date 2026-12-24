// Bundle the production reader and bridge, then drive native channel packets
// directly. No desktop process, external site or running core required.
const assert = require('node:assert/strict');
const path = require('node:path');
const engine = require('./check-browser.cjs');

async function check() {
  const { build } = await import('../ui/node_modules/vite/dist/node/index.js');
  const bundle = await build({
    configFile: false,
    logLevel: 'error',
    root: path.resolve('ui'),
    build: {
      write: false,
      minify: false,
      lib: {entry: path.resolve('ui/src/bridge.ts'), formats:['iife'], name:'reader'},
    },
  });
  const browser = await engine.launch({headless:true, timeout:15000});
  try {
    const page = await browser.newPage();
    await page.addScriptTag({content:bundle[0].output[0].code});
    const result = await page.evaluate(async () => {
      const expect = (ok, message) => { if (!ok) throw Error(message); };
      const packet = (id, body) => {
        const payload = id ? body : new TextEncoder().encode(JSON.stringify(body));
        const start = id ? 9 : 5;
        const b = new Uint8Array(start + payload.length), v = new DataView(b.buffer);
        v.setUint32(0, b.length - 4, true);
        if (id) {b[4]=1; v.setUint32(5,id,true);}
        b.set(payload,start);
        return b;
      };
      const data = Uint8Array.from({length:65527}, (_,i)=>i&255);
      const full = packet(1,data);
      let compared = 0;
      for (const step of [1,2,5,8,9,13,257,16384,65536]) {
        let input, at = 0;
        const sink = {data(bytes) {
          expect(bytes.buffer === input.buffer,'copied payload');
          for (const b of bytes) expect(b===data[at++],'out of order');
        }};
        const receive = reader.frameReader(()=>{throw Error('wrong stream');}, new Map([[1,sink]]));
        for (let i=0;i<full.length;i+=step) {
          input=full.slice(i,i+step);
          receive(input);
        }
        expect(at===data.length,'short read');
        compared+=at;
      }

      // Split a control and a terminal at every possible byte and combine
      // packets. Both must still reach the ordinary Client in order.
      const hello = packet(0,{t:'welcome'}), term = packet(9,data.subarray(0,7));
      const joined = new Uint8Array(hello.length+term.length);
      joined.set(hello); joined.set(term,hello.length);
      for (let i=0;i<=joined.length;i++) {
        const seen=[];
        const receive = reader.frameReader(f=>seen.push(f),new Map());
        receive(joined.slice(0,i)); receive(joined.slice(i));
        expect(seen.length===2 && JSON.parse(seen[0]).t==='welcome' &&
          seen[1].join() === '9,0,0,0,0,1,2,3,4,5,6', 'terminal or control');
      }

      let channel, id=0, connections=0;
      const acks=[], controls=[], replies=new Map();
      const push = b=>channel.onmessage(b.buffer);
      window.__TAURI_INTERNALS__ = {
        transformCallback:()=>1,
        invoke: async (cmd,p) => {
          if (cmd==='bridge_open') {
            channel=p.frames;
            channel.onmessage({target:'fixture',generation:1,connection:++connections});
          }
          if (cmd==='bridge_received') {
            expect(p.valid && p.connection===1,'ack connection');
            acks.push(p.sequence);
          }
          if (cmd==='bridge_send') {
            for(let at=0;at<p.length;) {
              const end=at+4+new DataView(p.buffer).getUint32(at,true);
              const msg=JSON.parse(new TextDecoder().decode(p.subarray(at+5,end)));
              if (msg.t==='call') {
                expect(!('ticket' in msg.args),'private ticket on wire');
                const s=msg.id;
                push(packet(0,{t:'reply',id:s,ok:{bytes:[],transfer:{s,lengths:msg.args.lengths}}}));
              } else controls.push(msg);
              at=end;
            }
          }
        },
      };
      const bridge = reader.tauriBridge();
      bridge.onframe = f=>{
        if (typeof f==='string') {
          const c=JSON.parse(f);
          if (c.t==='reply') replies.get(c.id)(c.ok);
        }
      };
      const client={
        bridge,
        control:msg=>bridge.send(JSON.stringify(msg)),
        call:(name,args)=>new Promise(resolve=>{
          replies.set(++id,resolve);
          bridge.send(JSON.stringify({t:'call',id,name,args}));
        }),
      };
      const start = (lengths,signal)=>reader.pageBytes(client,{lengths},lengths.slice(1).map((_,i)=>String(i)),signal);
      const close = (s,why='done')=>push(packet(0,{t:'close',s,why}));
      const rejected = async p=>expect(await p.then(()=>false,()=>true),'accepted broken transfer');
      const one=start([3,0,65524]), two=start([2*data.length+1]);
      await Promise.resolve();
      push(packet(2,data)); push(full); close(1); push(packet(2,data));
      await Promise.resolve();
      expect(controls.some(c=>c.t==='credit' && c.n===2*data.length && c.s===2),'credit');
      push(packet(2,[17])); close(2);
      const {bytes,cache} = await one;
      expect(bytes.join()==='0,1,2' && !cache.get('0').length && cache.get('1').length===65524 &&
        cache.get('1').every((b,i)=>b===data[i+3]), 'file boundaries');
      expect((await two).bytes.at(-1)===17,'interleaved read');
      const short=start([30]), changed=start([2]), over=start([1]), stop=new AbortController();
      const cancelled=start([100],stop.signal);
      await Promise.resolve();
      close(3);
      push(packet(4,[1,2])); close(4,'gone');
      push(packet(5,[1,2]));
      push(packet(6,[1,2])); stop.abort();
      await Promise.all([short,changed,over,cancelled].map(rejected));
      expect([5,6].every(s=>controls.some(c=>c.t==='close' && c.s===s)), 'cancel');
      const cut=start([100]);
      await Promise.resolve();
      push(packet(7,[1])); push(new Uint8Array());
      await rejected(cut);
      expect(acks.length===2 && acks[0]===8 && acks[1]===16,'batched acks');
      return {compared,acks,broken:5};
    });
    assert.equal(result.compared, 9*65527);
    console.log(engine.name(), result);
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e);process.exitCode=1; });
