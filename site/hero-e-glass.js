// Draws the first screen's glass: the page's own board under a bent ribbon of glass in the shape of the letter A, by
// following each ray through it. Hand-written WebGL2, no libraries; hero-e.js says from where, and when.
window.A52Glass = (canvas, narrow) => {
  'use strict';
  // ── The mark, in its own 1024 units (design/, "mark-codified-soft").
  const FACES = [
    'M 300 744 L 403.753554 396 C 424.324983 327.001331 456 280 516 280 L 567 280 C 549 280 538.886496 292.750333 533.743639 310 L 437.741787 632 C 416.027502 704.831928 371 744 300 744 Z',
    'M 567 280 C 580 280 588.258345 288.708648 593.115488 305 L 611.898459 368 C 619.32703 392.916186 625 420 625 446 C 625 526 591.136415 572.745434 528 598 L 456 626.8 C 469.714286 580.800887 472 545 528 521.6 L 550.481125 512 L 518.281746 404 L 541 309 C 545 291 555 280 567 280 Z',
    'M 610.705889 364 L 724 744 C 656 744 607.686784 703.873614 586.258213 632 L 574.332517 592 C 616 564 632 518 632 465 C 632 431 618.991603 391.791131 610.705889 364 Z',
  ];
  function outline(d) {                    // Straight pieces along one face's edge: x0, y0, x1, y1, one unit high.
    const t = d.match(/[MLCZ]|-?\d*\.?\d+/g), out = [];
    let i = 0, at, first;
    const point = () => [(parseFloat(t[i++]) - 512) / 464, (parseFloat(t[i++]) - 512) / 464];
    const to = (p) => { if (Math.hypot(p[0] - at[0], p[1] - at[1]) > 1e-6) out.push([...at, ...p]); at = p; };
    while (i < t.length) {
      const c = t[i++];
      if (c === 'M') at = first = point();
      else if (c === 'L') to(point());
      else if (c === 'C') {
        const a = at, b = point(), e = point(), f = point();
        for (let k = 1; k <= 20; k++) { const u = k / 20, v = 1 - u; to([0, 1].map((n) => v * v * v * a[n] + 3 * v * v * u * b[n] + 3 * v * u * u * e[n] + u * u * u * f[n])); }
      } else to(first);
    }
    return out;
  }

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n';
  const FULL = HEAD + 'void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); gl_Position=vec4(p*2.-1.,0.,1.); }';
  const SPAN = 1.5;                        // The baked shape covers this many letter heights, centred on the letter.

  // Baked once, in full precision: the distance to the edge, a soft distance without a crease along the middle, how high
  // the ribbon lies and how far along it a place is (left foot 0, over the fold, right foot 1); and which way both the
  // soft distance and the height fall there.
  const BAKE = HEAD + `
uniform sampler2D uEdges; uniform vec3 uCount; uniform float uSide; layout(location=0) out vec4 o; layout(location=1) out vec4 l;
const float PI=3.14159265, E=.001;
// One bent surface carries all three faces: it swells at the fold and rolls back over the top and at the feet.
float height(vec2 p){ vec2 b=p-vec2(.13,-.13); float roll=clamp((-.36-p.y)/.15,0.,1.), foot=clamp((p.y-.34)/.22,0.,1.);
  return .055*exp(-(b.x*b.x/.05+b.y*b.y/.11))+.012*sin(p.y*7.+p.x*3.)-.12*(1.-sqrt(1.-roll*roll*.95))-.04*foot*foot; }
void main(){
  vec2 p=(gl_FragCoord.xy/uSide-.5)*${SPAN.toFixed(1)}; float best=-9.; o=l=vec4(0.);
  for(int f=0;f<3;f++){
    float near=9.; vec3 sum=vec3(0.); vec2 away=vec2(0.); bool inside=false; int n=int(uCount[f]);
    for(int i=0;i<n;i++){
      vec4 e=texelFetch(uEdges,ivec2(i,f),0); vec2 a=e.xy,b=e.zw,d=b-a; float len=length(d); vec2 u=d/len;
      if((a.y>p.y)!=(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside=!inside;
      // The place itself and one step to its right and below. Every piece of the edge weighs by the fourth power of its
      // nearness, so no ridge forms where two edges are equally far.
      vec3 qx=vec3(p.x,p.x+E,p.x)-a.x, qy=vec3(p.y,p.y,p.y+E)-a.y, s=qx*u.x+qy*u.y, h=abs(qx*u.y-qy*u.x);
      vec2 c=p-a-u*clamp(s.x,0.,len); float far=length(c); if(far<near){ near=far; away=c; } h=max(h,.002); vec3 h2=h*h, s0=-s, s1=len-s;
      sum+=(s1/(h2+s1*s1)-s0/(h2+s0*s0))/(2.*h2)+(atan(s1/h)-atan(s0/h))/(2.*h2*h);
    }
    float d=inside?near:-near;
    if(d>best){ best=d;
      vec3 soft=pow(max(sum*2./PI,vec3(1e-6)),vec3(-1./3.)); float deep=inside?smoothstep(.002,.012,near):0.;
      vec2 m=p*464.+512.; float a;
      if(f==0) a=.4*clamp(dot(m-vec2(300.,744.),vec2(240.,-459.))/268281.,0.,1.);
      else if(f==1) a=.4+.35*clamp((m.y-285.)/335.,0.,1.);
      else a=.75+.25*clamp((m.y-364.)/380.,0.,1.);
      o=vec4(d,mix(d,soft.x,deep),height(p),a);
      l=vec4(mix(away/max(near,1e-6)*sign(d),(soft.yz-soft.x)/E,deep),vec2(height(p+vec2(E,0.))-height(p-vec2(E,0.)),height(p+vec2(0.,E))-height(p-vec2(0.,E)))/(2.*E)); }
  } }`;

  // The board as the eye finds it: its dotted ground (the same light as site/ground.js) under the photographed windows.
  const BOARD = `
uniform vec2 uSize; uniform float uDpr; uniform vec3 uEye, uFrom; uniform mat3 uTurn;
uniform sampler2D uBoard, uClose, uShape; uniform vec4 uMap, uNear; uniform float uWarm, uLift, uGround; uniform vec4 uLight; uniform vec3 uTone[3];
uniform vec4 uTerm[4]; uniform vec4 uRun[4];
const float PI=3.14159265;
float hash(vec2 v){ vec3 q=fract(vec3(v.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float squared(vec2 v){ return dot(v,v); }
float lum(vec3 c){ return dot(c,vec3(.3,.59,.11)); }
struct Net { mat2 back; float reach, g, part; };
Net net(vec2 dx, vec2 dy){ Net n; n.reach=max(length(vec2(dx.x,dy.x)),length(vec2(dx.y,dy.y)));
  float level=max(0.,log2(15.*n.reach/24.)), low=floor(level); n.part=level-low; n.g=24.*exp2(low); n.back=inverse(mat2(dx,dy)); return n; }
vec3 ground(vec2 w, Net n, vec2 px){
  vec2 node=floor(w/n.g+.5), off=w-node*n.g; float seed=hash(node);
  float keep=all(lessThan(abs(mod(node,2.)),vec2(.5)))?1.:1.-smoothstep(.1,.9,n.part);
  float light=uLight.w*exp(-squared(node*n.g-uLight.xy)/(uLight.z*uLight.z));
  float warm=clamp(uWarm*1.7-seed*.7,0.,1.), r=.82+1.9*warm+.16*light;
  vec2 q=n.back*off; float disc=1.-smoothstep(r-.55,r+.55,length(q)); vec2 sq=abs(q);
  float square=1.-smoothstep(r*1.15-.4,r*1.15+.4,max(sq.x,sq.y)), lit=mix(disc,square,step(.04,warm));
  vec2 s=px/(uSize/uDpr); float x=s.x+.22*(s.y-.5);
  vec3 band=mix(uTone[0],uTone[1],smoothstep(.25,.62,x)); band=mix(band,uTone[2],smoothstep(.6,.95,x));
  vec3 tone=mix(vec3(.69,.69,.72),mix(vec3(1.),band,.82),clamp(warm*1.3,0.,1.));
  lit*=keep*smoothstep(26.,7.,n.reach)*min(1.,.29+.5*light+.7*warm)*(1.-smoothstep(-.12,.02,-s.y-.1*seed));
  return mix(vec3(10.,10.,11.)/255.,tone,clamp(lit,0.,1.)); }
// A window's picture. In a running terminal the lines move up, row by row, and the last one is being written.
vec4 windows(vec2 w, float lod){
  float blank=0., caret=0.;
  for(int i=0;i<3;i++){ vec2 q=w-uTerm[i].xy;
    if(uRun[i].w>0. && q.x>=0. && q.y>=0. && q.x<uTerm[i].z && q.y<uTerm[i].w){
      float rows=uTerm[i].w/15., row=floor(q.y/15.), col=q.x/8.;
      w.y+=(mod(row+uRun[i].x,rows)-row)*15.;
      if(row==rows-1. && col>uRun[i].y){ blank=1.; caret=step(col,uRun[i].y+1.)*uRun[i].z; } } }
  vec4 c; vec2 n=(w-uNear.xy)/uNear.zw; if(n.x>0. && n.y>0. && n.x<1. && n.y<1.) c=textureLod(uClose,n,lod+1.); else c=textureLod(uBoard,(w+uMap.xy)*uMap.zw,lod);
  if(blank>0.) c=vec4(mix(vec3(10.,10.,11.)/255.,vec3(.80,.86,.90),caret),1.);
  return c; }
vec3 rise(vec3 c){ return mix(c,1.-exp(-c*2.1),uLift); }
vec3 scene(vec2 w, vec2 low, float lod, Net n, vec2 px){ vec4 t=windows(w,lod); return rise(t.rgb)+(1.-t.a)*ground(low,n,px)*uGround; }
vec2 meet(vec3 o, vec3 d, float z){ return o.xy+d.xy*((z-o.z)/min(d.z,-1e-4)); }
vec3 look(vec2 px){ return uTurn*vec3(px-uEye.xy,-uEye.z); }
`;
  const GLASS = `
uniform vec4 uPlace; uniform mat3 uHold; uniform vec4 uFace[3]; uniform vec2 uUnder[3];   // where the letter's middle lies, its height; how it is turned
vec4 shape(vec2 p){ return texture(uShape,p/${SPAN.toFixed(1)}+.5); }
`;

  // Around the letter: the same board, nearly dark, and the light that comes through the glass onto it.
  const NIGHT = HEAD + BOARD + GLASS + `
uniform float uNight, uGlow, uBeam, uTime; uniform vec4 uCalm; uniform vec2 uSun; out vec4 o;
void main(){
  vec2 px=vec2(gl_FragCoord.x,uSize.y-gl_FragCoord.y)/uDpr; vec3 d=look(px);
  vec2 w=meet(uFrom,d,0.), low=meet(uFrom,d,-150.); vec2 dx=dFdx(low)*uDpr, dy=dFdy(low)*uDpr;
  vec2 tx=dFdx(w), ty=dFdy(w); float lod=.5*log2(max(max(dot(tx,tx),dot(ty,ty)),1e-6))-.35;
  vec3 c=scene(w,low,lod,net(dx,dy),px);
  float dark=uNight;
  if(uGlow>0.001){
    vec2 g=(px-uPlace.xy)/uPlace.w; float away=max(-shape(g).r,0.);
    // The letter's light on the board, thrown down and to the right and a little larger than the letter: its rounded edge
    // gathers it into a line, the flat lets a pale pool through, and each colour lands at its own distance.
    vec3 gather=vec3(0.), pool=vec3(0.);
    for(int i=0;i<3;i++){ float t=float(i)-1.; vec4 s=shape((g-uSun*(1.+.16*t))/(1.05+.018*t));
      gather[i]=exp(-pow((s.r-.016)/.015,2.))+.35*exp(-pow((s.r-.045)/.03,2.)); pool[i]=smoothstep(-.05,.06,s.r); }
    vec3 light=uTone[0]*gather.x+uTone[1]*gather.y*1.15+uTone[2]*gather.z*1.25+(uTone[0]*pool.x+uTone[1]*pool.y+uTone[2]*pool.z)*.13;
    vec2 q=max(abs(px-.5*(uCalm.xy+uCalm.zw))-.5*(uCalm.zw-uCalm.xy),0.); float calm=smoothstep(0.,170.,length(q));
    dark=mix(uNight,uNight*.35+.15*exp(-away*3.2),uGlow)*calm;
    c=c*dark+uGlow*calm*uBeam*light*(c*.92+.026);
  } else c*=dark;
  c+=(hash(gl_FragCoord.xy)-.5)/255.;
  o=vec4(c,1.); }`;

  // What lives in the glass: flakes finer than a pixel is wide, each at its own depth in the body. One appears, darts a
  // short way, comes to rest, turns over and is gone; none goes where another goes. They gather in pockets that form and
  // dissolve, and a pocket holds a breath of light. A flake is dark until it lies so that it throws the lamp back, and it
  // parts that light as the prism does, green to one side and violet to the other.
  const FLAKES = `
const int DEPTHS=9;
uniform vec4 uFizz; uniform vec2 uStir;    // how bright, how many, a flake's room in letter heights, a CSS pixel in letter heights; how far a press has come along the ribbon, how much it stirs
vec3 lot(vec3 v){ v=fract(v*vec3(.1031,.1030,.0973)); v+=dot(v,v.yxz+33.33); return fract((v.xxy+v.yxx)*v.zyx); }
float along(vec2 p, vec2 a, vec2 b){ vec2 d=b-a, q=p-a; return length(q-d*clamp(dot(q,d)/max(dot(d,d),1e-9),0.,1.)); }
// Two slow fields, for the green and the violet light. Each corner breathes at its own pace, so nothing flows anywhere.
vec2 pocket(vec2 p){ vec2 id=floor(p), f=p-id, v=vec2(0.); f=f*f*(3.-2.*f);
  for(int i=0;i<4;i++){ vec2 o=vec2(float(i&1),float(i>>1)); vec3 h=lot(vec3(id+o,5.)); vec2 w=mix(1.-f,f,o); v+=w.x*w.y*(.5+.5*sin(h.xy*6.2831853+uTime*(.35+.55*h.z)*vec2(1.,-1.13))); }
  return v; }
const vec3 GREEN=vec3(.10,.95,.62), VIOLET=vec3(.56,.20,1.);
vec3 flakes(vec3 a, vec2 way, vec2 field, float wake){
  vec3 sum=vec3(0.); float many=uFizz.y*(.30+1.75*max(field.x,field.y))*(1.+wake);
  vec2 ax=dFdx(a.xy), ay=dFdy(a.xy), wx=dFdx(way), wy=dFdy(way);
  for(int i=0;i<DEPTHS;i++){
    // Two kinds: the fizz, many and as fine as a pixel, never at rest; and in every second depth a few larger flakes that catch the lamp.
    float t=(float(i)+.6)/float(DEPTHS), turn=float(i)*2.4, large=float(i%2), room=uFizz.z*mix(.62,1.2,large), pixel=uFizz.w/room;
    mat2 m=mat2(cos(turn),sin(turn),-sin(turn),cos(turn));
    vec2 g=m*(a.xy+way*t)/room+float(i)*17.31, id=floor(g), at=g-id; float wide=max(length(ax+wx*t),length(ay+wy*t))/room;
    float blur=max(1.,.45*wide/(pixel/uDpr));     // Where the edge squeezes the body together, a flake grows dim instead of flickering.
    vec3 own=lot(vec3(id,float(i)*7.+3.)); float span=mix(.42,1.05,own.x)*mix(1.,1.35,large), clock=uTime/span+own.y*61., turnNo=floor(clock), l=clock-turnNo;
    vec3 r=lot(vec3(id+turnNo*vec2(3.7,5.3),float(i)*11.+mod(turnNo,97.))), q=lot(r*91.7+own*13.1);
    float here=smoothstep(0.,.10,many*mix(1.,.92,large)-r.x); if(here<=0.) continue;
    // Fast at first, then slower, on a bent way of its own, and gone before it would stand still: resting points would make a night sky.
    float w=r.y*6.2831853, run=mix(.30,.52,r.z), before=max(l-.060/span,0.), now=1.-pow(1.-l,1.3), was=1.-pow(1.-before,1.3), bow=(q.z-.5)*.95;
    vec2 dir=vec2(cos(w),sin(w)), side=vec2(-dir.y,dir.x), from=.5+(q.xy-.5)*.12-dir*.5*run-side*bow*.12;
    vec2 p1=from+dir*run*now+side*bow*(now-now*now), p0=from+dir*run*was+side*bow*(was-was*was);
    float size=pixel*mix(.48,.62+.42*q.z,large)*blur*(1.+.5*t); vec2 part=normalize(p1-p0+1e-6)*pixel*.55*(1.+t);
    float dg=along(at,p0+part,p1+part), dv=along(at,p0-part,p1-part); if(min(dg,dv)>max(size*2.6,pixel*14.*large)) continue;
    // It turns over as it goes. Its face is seen in the lamp's direction for a moment only, and that direction turns with the letter.
    float spin=uTime*mix(3.,8.,q.x)*(q.y<.5?-1.:1.)+own.z*6.28; vec3 n=normalize(vec3(sin(spin)*.55,cos(spin*.77+q.z*6.)*.55,1.));
    vec3 back=uHold*n; float flash=pow(max(dot(vec3(2.*back.x*back.z,2.*back.y*back.z,2.*back.z*back.z-1.),vec3(.27,-.41,.87)),0.),6.);
    float life=smoothstep(0.,.08,l)*(1.-smoothstep(.55,.95,l)), dash=1./(1.+length(p1-p0)/(pixel*5.)), lean=smoothstep(.35,.65,own.z);   // A dart spreads its light over the way it covers.
    // Most are hardly there; a few burn.
    float glow=life*mix((.16+.34*own.z*own.z)*(1.+3.2*flash),.10+3.1*flash*mix(.35,1.,q.y),large)*here*mix(.6,1.,dash)/(blur*sqrt(blur))*mix(1.1,.6,t);
    vec2 core=exp(-vec2(dg*dg,dv*dv)/(size*size))+exp(-vec2(dg*dg,dv*dv)/(pixel*pixel*46.))*.13*large;
    core*=vec2(1.-.85*lean,.15+.85*lean);
    sum+=glow*(GREEN*core.x+VIOLET*core.y*1.35);
  }
  return sum; }
`;
  const LENS = HEAD + `#define TAPS ${narrow ? 9 : 16}
` + BOARD + GLASS + `
uniform float uBend, uDepth, uRound, uDome, uIndex, uSpread, uShine, uTime; uniform vec4 uPulse; out vec4 o;
float thick(float d){ float x=clamp(d/uRound,0.,1.); return uDepth*sqrt(max(1.-(1.-x)*(1.-x),0.))+uDome*smoothstep(0.,1.,clamp(d/.13,0.,1.)); }
float slope(float d){ float x=clamp(d/uRound,.012,1.), y=1.-x; float u=clamp(d/.13,0.,1.); return uDepth/uRound*y/sqrt(1.-y*y)+uDome/.13*6.*u*(1.-u); }
uniform sampler2D uLean;
vec4 lean(vec2 p){ return texture(uLean,p/${SPAN.toFixed(1)}+.5); }
// The studio the glass stands in: a long lamp above and to the left, a thin one at the right, and the three colours
// around them. r.y points down, r.z to the eye.
vec3 studio(vec3 r){
  float along=r.x*.55-r.y*.83, across=r.x*.83+r.y*.55;
  float lamp=smoothstep(.16,.06,abs(along-.52))*smoothstep(.95,.35,abs(across+.10))*4.2;
  float strip=smoothstep(.05,.015,abs(r.x-.66+r.y*.12))*smoothstep(.9,.3,abs(r.y))*2.4;
  vec3 c=vec3(1.,.985,.96)*lamp+vec3(.93,.96,1.)*strip;
  c+=uTone[0]*smoothstep(-.20,-.95,r.x-.1*r.y)*1.1+uTone[1]*smoothstep(.15,.95,-r.y*.8+r.x*.5)*1.2+uTone[2]*smoothstep(.25,.95,r.x*.9+r.y*.45)*1.3;
  return c; }
// Where light of one index meets the windows (xy) and the ground under them (zw).
vec4 leave(vec3 d, vec3 nf, vec3 nb, float index, vec3 from, vec4 view, vec2 under, vec2 w0, vec2 l0, inout float lost){
  vec3 r1=refract(d,nf,1./index), r2=refract(r1,nb,index); float gone=0.;
  if(dot(r2,r2)<.5){ r2=reflect(r1,nb); gone=1.; }
  vec3 o=uHold*r2; lost+=max(gone,smoothstep(-.30,-.12,o.z)); o.z=min(o.z,-.12); o=uTurn*o;
  vec2 hit=meet(from,o,0.), deep=meet(from,o,-150.)-hit; hit=view.xy+(hit-under)*view.z;
  return vec4(mix(w0,hit,uBend),mix(l0,hit+deep,uBend)); }${FLAKES}
void main(){
  vec2 px=vec2(gl_FragCoord.x,uSize.y-gl_FragCoord.y)/uDpr;
  vec3 eye=(vec3(uEye.xy,uEye.z)-uPlace.xyz)*uHold/uPlace.w, d=normalize(vec3(px-uEye.xy,-uEye.z)*uHold);
  // The letter's outline, on its own bent surface.
  vec3 p=eye-d*(eye.z/d.z); vec4 s=shape(p.xy);
  for(int i=0;i<3;i++){ p=eye+d*((s.b-eye.z)/d.z); s=shape(p.xy); }
  float unit=1./(uPlace.w*uDpr), cover=clamp(.5+s.r/unit*.9,0.,1.);
  vec3 sight=look(px); vec2 w0=meet(uFrom,sight,0.), l0=meet(uFrom,sight,-150.); vec2 dx=dFdx(l0)*uDpr, dy=dFdy(l0)*uDpr; Net n=net(dx,dy);
  vec2 tx=dFdx(w0), ty=dFdy(w0); float foot=sqrt(max(max(dot(tx,tx),dot(ty,ty)),1e-6));
  if(cover<=0.) discard;
  // Into the glass: the first place on the ray that lies under the front face.
  float from=(.12-eye.z)/d.z, till=(-.12-eye.z)/d.z, t=from, last=from, over=1., deep0=-1.; vec3 a=p; bool met=false;
  for(int i=0;i<14;i++){ t=mix(from,till,(float(i)+1.)/14.); vec3 q=eye+d*t; vec4 k=shape(q.xy); float h=q.z-k.b-thick(k.g); if(k.g>0. && h<0.){ met=true; deep0=h; break; } last=t; over=k.g>0.?h:.02; }
  if(met){ for(int i=0;i<5;i++){ float m=.5*(last+t); vec3 q=eye+d*m; vec4 k=shape(q.xy); float h=q.z-k.b-thick(k.g); if(k.g>0. && h<0.){ t=m; deep0=h; } else { last=m; over=k.g>0.?h:.02; } } a=eye+d*mix(last,t,over/(over-deep0)); }
  vec4 k=shape(a.xy), ga=lean(a.xy); vec2 gd=ga.xy, gz=ga.zw;
  float sl=slope(max(k.g,0.)); vec3 nf=normalize(vec3(-(gz+sl*gd),1.));
  float facing=clamp(-dot(d,nf),0.,1.), mirror=.04+.96*pow(1.-facing,5.);
  vec3 in0=refract(d,nf,1./uIndex);
  // Through it, to the place where the ray leaves.
  float b0=0., b1=.34, f0=.001, f1=-.01;
  for(int i=1;i<=10;i++){ float m=.0015+.34*pow(float(i)/10.,1.6); vec3 q=a+in0*m; vec4 e=shape(q.xy); float h=e.g<0.?-.02:thick(e.g)-abs(q.z-e.b); if(h<0.){ b1=m; f1=h; break; } b0=m; f0=max(h,1e-5); }
  for(int i=0;i<7;i++){ float m=.5*(b0+b1); vec3 q=a+in0*m; vec4 e=shape(q.xy); float h=e.g<0.?-.02:thick(e.g)-abs(q.z-e.b); if(h<0.){ b1=m; f1=h; } else { b0=m; f0=max(h,1e-5); } }
  vec3 b=a+in0*mix(b0,b1,f0/(f0-f1)); vec4 e=shape(b.xy), gb=lean(b.xy); vec2 hd=gb.xy, hz=gb.zw;
  float sb=slope(max(e.g,0.))*smoothstep(0.,.004,k.r+.002); vec3 nb=b.z<e.b ? normalize(vec3(-(hz-sb*hd),1.)) : -normalize(vec3(-(hz+sb*hd),1.));
  if(dot(in0,nb)>0.) nb=-nb;
  float pulse=uPulse.y*exp(-pow((k.a-uPulse.x)/uPulse.z,2.));
  vec3 G=vec3(0.),B=vec3(0.),V=vec3(0.),weigh=vec3(0.); float lost=0.;
  vec3 at=uPlace.xyz+uHold*b*uPlace.w-vec3(uEye.xy,0.);
  // Each face of the fold is a prism of its own: it looks at its own place on the board.
  int face=k.a<.4?0:k.a<.75?1:2; vec4 view=uFace[face]; vec2 under=uUnder[face];
  float part=.10+.90*smoothstep(.12,.55,length(nf.xy-nb.xy)), spread=uSpread*(part+1.2*pulse);
  // Green leaves the glass least bent and violet most. How far apart the two arrive says how many steps lie between.
  vec3 posB=uTurn*(at-vec3(0.,0.,uEye.z))+uFrom;
  vec4 w1=leave(d,nf,nb,uIndex-.5*spread,posB,view,under,w0,l0,lost), w2=leave(d,nf,nb,uIndex+.5*spread,posB,view,under,w0,l0,lost); lost*=.5;
  float step1=foot*max(view.z,.6), apart=length(w2.xy-w1.xy); int N=int(clamp(ceil(apart/(step1*1.6)),1.,float(TAPS)));
  vec4 mid=.5*(w1+w2); vec2 wx=dFdx(mid.xy), wy=dFdy(mid.xy);
  float lod=log2(max(max(step1*.8,apart/float(max(N,2))*.9),min(max(length(wx),length(wy))*.75,48.)))-.25;
  Net seen=net(mix(dx,dFdx(mid.zw)*uDpr,uBend),mix(dy,dFdy(mid.zw)*uDpr,uBend)); if(seen.reach<n.reach*3. && seen.reach>n.reach*.2) n=seen;   // The dots stay round where the glass draws the ground wide.
  if(N==1) G=B=V=scene(mid.xy,mid.zw,lod,n,px);
  else {
    float jit=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
    for(int i=0;i<N;i++){
      float u=(float(i)+.5+jit*.7)/float(N), none; vec4 w=leave(d,nf,nb,uIndex+spread*(u-.5),posB,view,under,w0,l0,none);
      vec3 c=scene(w.xy,w.zw,lod,n,px), own=smoothstep(vec3(.36,.32,.32),vec3(.12,.12,.12),abs(vec3(.12,.5,.88)-u))+.004;
      G+=c*own.x; B+=c*own.y; V+=c*own.z; weigh+=own; }
    G/=weigh.x; B/=weigh.y; V/=weigh.z; }
  // Where the colours meet, the picture keeps its own; where they part, each side takes the ribbon's green, blue or violet.
  vec3 same=min(min(G,B),V); vec3 c=same+(uTone[0]*lum(G-same)*1.25+uTone[1]*lum(B-same)*1.7+uTone[2]*lum(V-same)*1.9)*1.15;
  lost*=uBend; vec3 inner=uHold*reflect(in0,nb); c=mix(c,studio(inner)*.55,lost);
  // The flakes keep to where the glass shows little: deep in its edges and over empty ground. Type is where the picture
  // changes within a line's height, and there are none.
  float dark=9., bright=0.; for(int i=0;i<5;i++){ vec2 o=i==0?vec2(0.):vec2(float(i&1)*2.-1.,float(i>>1&1)*2.-1.)*vec2(17.,8.); float v=lum(textureLod(uBoard,(mid.xy+o+uMap.xy)*uMap.zw,2.6).rgb); dark=min(dark,v); bright=max(bright,v); }
  float room=(1.-smoothstep(.012,.050,bright-dark))*mix(1.,.45,smoothstep(.12,.30,dark));
  room=max(room,smoothstep(.030,.012,k.r)*.9)*smoothstep(1.5,8.,s.r/unit);
  float wake=uStir.y*exp(-pow(max(uStir.x-k.a,0.)/.30,2.))*step(k.a,uStir.x);
  float much=uFizz.x*(1.+wake*.6), rest=(1.-smoothstep(.055,.125,lum(textureLod(uBoard,(mid.xy+uMap.xy)*uMap.zw,5.2).rgb)))*smoothstep(1.5,8.,s.r/unit);
  if(much>.02){ vec2 way=in0.xy/max(-in0.z,.35)*.12, field=pocket((a.xy+way*.5)*8.5+3.1); field*=field*field*1.25;
    c+=(GREEN*field.x*.55+VIOLET*field.y)*(.045+.055*wake)*rest*much; if(room*much>.03) c+=flakes(a,way,field,wake*2.5)*room*much; }
  // The surface: what it mirrors, a glow along its rounded edge in the ribbon's colour there, and a hairline of light.
  vec3 hue=mix(uTone[0],mix(uTone[1],uTone[2],smoothstep(.62,.86,k.a)),smoothstep(.30,.50,k.a));
  vec3 r=uHold*reflect(d,nf); vec3 seen2=studio(r);
  // Over the last pixels before the outline the edge turns through every direction at once: there it only glows. So it
  // does where the ribbon is thinner than its own rounding, as at the right leg's beginning.
  float sliver=max((1.-min(length(gd),1.))*(1.-smoothstep(.012,.034,k.g)),step(.7501,k.a)*(1.-smoothstep(.812,.852,k.a))), turn=smoothstep(1.5,7.,s.r/unit)*(1.-sliver); c=mix(c,hue*.14,sliver*uShine); c=c*(1.-mirror*uShine)+mix(hue*.35,seen2,turn)*mirror*uShine*1.25;
  float rim=exp(-max(k.r,0.)/.012); vec4 gp=lean(p.xy); vec2 out2=-gp.xy/max(length(gp.xy),1.);
  c+=uShine*(hue*(.05+.55*pulse)*rim+vec3(.010,.011,.014)*(1.+1.8*smoothstep(.2,-.45,a.y)));
  float sheen=exp(-pow((r.x*2.6+r.y*1.5+a.x*.9+a.y*.35+.10)/.13,2.))+.55*exp(-pow((r.x*2.6+r.y*1.5+a.x*.9+a.y*.35-.32)/.05,2.));
  c+=uShine*sheen*vec3(.052,.056,.064)*(1.-lost);
  c*=1.+.9*pulse;
  float lit=clamp(dot(out2,vec2(-.56,-.83))*.5+.5,0.,1.); c=mix(c,hue*(.16+.5*lit*lit+pulse),uShine*(1.-smoothstep(1.5,6.5,s.r/unit))); vec3 hair=mix(hue*1.15,vec3(.96,.98,1.),lit*lit)*(.30+.62*lit*lit+pulse);
  c=mix(c,hair,uShine*(1.-smoothstep(.8,3.6,s.r/unit)));
  c+=(hash(gl_FragCoord.xy+3.)-.5)/255.;
  o=vec4(c*cover,cover); }`;

  // ── Drawing.
  const TONES = new Float32Array([0, .82, .56, .06, .42, .94, .42, .06, 1]);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
  if (!gl) return null;
  const float = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
  if (!float) return null;
  gl.getExtension('OES_texture_float_linear');
  const programs = [];
  function program(fragment) {
    const p = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, FULL], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(kind); gl.shaderSource(s, source); gl.compileShader(s); gl.attachShader(p, s); p.last = s; }
    gl.linkProgram(p); programs.push(p);
    return p;
  }
  const bake = program(BAKE), night = program(NIGHT), lens = program(LENS);
  const later = gl.getExtension('KHR_parallel_shader_compile');
  const compiled = () => programs.every((p) => !later || gl.getProgramParameter(p, later.COMPLETION_STATUS_KHR));
  function names(p) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn(gl.getShaderInfoLog(p.last) || gl.getProgramInfoLog(p)); return null; }
    const u = {};
    for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i--;) { const n = gl.getActiveUniform(p, i).name; u[n.replace('[0]', '')] = gl.getUniformLocation(p, n); }
    return u;
  }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const texture = (filter = gl.LINEAR) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
  let shape, slopes, board, close, map, near, at = null;
  const step = () => new Promise((d) => requestAnimationFrame(d));
  function carve(side) {
    const lines = FACES.map(outline), wide = Math.max(...lines.map((l) => l.length)), data = new Float32Array(wide * 3 * 4);
    lines.forEach((l, f) => l.forEach((e, i) => data.set(e, (f * wide + i) * 4)));
    const edges = texture(gl.NEAREST); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, wide, 3, 0, gl.RGBA, gl.FLOAT, data);
    [shape, slopes] = [0, 1].map(() => { const t = texture(); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, side, side); return t; });
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); [shape, slopes].forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.viewport(0, 0, side, side); gl.useProgram(bake); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, edges);
    gl.uniform1i(at.bake.uEdges, 0); gl.uniform3f(at.bake.uCount, ...lines.map((l) => l.length)); gl.uniform1f(at.bake.uSide, side);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(edges);
  }
  // A photograph goes up in strips, one a frame, so that no frame carries all of it.
  async function hang(image, size) {
    const { width, height } = image, t = texture(gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 7, gl.RGBA8, width, height); size?.(width, height);
    for (let y = 0; y < height; y += 256) {
      const part = await createImageBitmap(image, 0, y, width, Math.min(256, height - y)); await step();
      gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, gl.RGBA, gl.UNSIGNED_BYTE, part); part.close();
    }
    image.close(); await step(); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); await step();
    return t;
  }
  return {
    gl,
    /** The programs, the baked letter and the two photographs; nothing here takes a whole frame. `close` says where on the canvas the near one lies. */
    async load(place) {
      const files = ['board', 'close'].map((name) => fetch('assets/hero-e/' + name + (narrow ? '-narrow' : '-wide') + '.webp').then((r) => { if (!r.ok) throw Error(name + ' ' + r.status); return r.blob(); }).then((b) => createImageBitmap(b)));
      files.forEach((f) => f.catch(() => {}));
      while (!compiled()) await step();
      at = { bake: names(bake), night: names(night), lens: names(lens) };
      if (!at.bake || !at.night || !at.lens) throw Error('shader');
      carve(narrow ? 512 : 1024); await step();
      [board, close] = [await hang(await files[0], (w, h) => { map = [60, 60, 1 / w, 1 / h]; }), await hang(await files[1])]; near = place;
    },
    size(w, h) { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } },
    draw(s) {
      const W = canvas.width, H = canvas.height;
      gl.viewport(0, 0, W, H); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, slopes); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, close); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, board); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shape);
      const common = (u) => {
        gl.uniform1i(u.uShape, 0); gl.uniform1i(u.uBoard, 1); gl.uniform1i(u.uClose, 2); gl.uniform4fv(u.uNear, near); gl.uniform2f(u.uSize, W, H); gl.uniform1f(u.uDpr, s.dpr);
        gl.uniform3fv(u.uEye, s.eye); gl.uniform3fv(u.uFrom, s.from); gl.uniformMatrix3fv(u.uTurn, false, s.turn); gl.uniform4fv(u.uMap, map);
        gl.uniform1f(u.uWarm, s.warm); gl.uniform1f(u.uLift, s.lift); gl.uniform1f(u.uGround, 1); gl.uniform4fv(u.uLight, s.light); gl.uniform3fv(u.uTone, TONES);
        gl.uniform4fv(u.uTerm, s.terms); gl.uniform4fv(u.uRun, s.runs); gl.uniform4fv(u.uPlace, s.place); gl.uniformMatrix3fv(u.uHold, false, s.hold); gl.uniform1f(u.uTime, s.time);
      };
      gl.disable(gl.BLEND);
      if (!s.glass || !s.filled || s.box[2] < W || s.box[3] < H) {
        const u = at.night; gl.useProgram(night); common(u);
        gl.uniform1f(u.uNight, s.night); gl.uniform1f(u.uGlow, s.glow); gl.uniform1f(u.uBeam, s.beam); gl.uniform4fv(u.uCalm, s.calm); gl.uniform2fv(u.uSun, s.sun);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (s.glass) {
        const u = at.lens, [x, y, w, h] = s.box; gl.useProgram(lens); common(u); gl.uniform1i(u.uLean, 3);
        gl.uniform1f(u.uBend, s.bend); gl.uniform4fv(u.uFizz, s.fizz); gl.uniform2fv(u.uStir, s.stir); gl.uniform4fv(u.uFace, s.faces); gl.uniform2fv(u.uUnder, s.under); gl.uniform1f(u.uDepth, s.depth); gl.uniform1f(u.uRound, s.round); gl.uniform1f(u.uDome, s.dome); gl.uniform1f(u.uIndex, s.index); gl.uniform1f(u.uSpread, s.spread); gl.uniform1f(u.uShine, s.shine); gl.uniform4fv(u.uPulse, s.pulse);
        gl.enable(gl.SCISSOR_TEST); gl.scissor(x, H - y - h, w, h); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
      }
    },
  };
};
