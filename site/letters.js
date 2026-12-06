// The original footer ident.
function letterPainter(wm,colours) {
  const each = (nodes,fn) => Array.from(nodes).forEach(fn);
  const sm = (a,b,x) => {
    const t = Math.max(0,Math.min(1,(x-a)/(b-a)));
    return t*t*(3-2*t);
  };
    var gls = wm.querySelectorAll('.gl'), sts = wm.querySelectorAll('.st'), items = [], K = 9, DF = 620, TONE = ['rgb(241,237,230)', 'rgb(201,201,204)', 'rgb(168,170,176)'];
    var rgb = function (c) { return c.match(/\d+/g).map(Number); }, mix = function (a, b, t) { var A = rgb(a), B = rgb(b); return 'rgb(' + A.map(function (v, i) { return Math.round(v + (B[i] - v) * t); }).join(',') + ')'; };
    each(gls, function (gl, li) { var mine = Array.prototype.filter.call(sts, function (s) { return s.getAttribute('data-g') === gl.getAttribute('data-g'); });
      each(gl.querySelectorAll('.fc'), function (fc, i) { var st = mine[i]; if (!st) return; var tone = +fc.getAttribute('data-tone'), mask = document.getElementById(st.getAttribute('mask').slice(5, -1));
        items.push({ fc: fc, st: st, rect: st.firstElementChild, cuts: Array.prototype.map.call(mask.querySelectorAll('.cut'), function (c) { return { el: c, k: +c.getAttribute('data-k') }; }), tone: tone, t0: li * 150 + (tone ? 90 + tone * 45 : 0) }); }); });
    function paintLetters(ms) { items.forEach(function (it) { var u = (ms - it.t0) / DF;
        if (u <= 0) { it.fc.style.opacity = 0; it.st.style.display = 'none'; }
        else if (u < 1) { var e = u * u * (3 - 2 * u), th = 0.9 + (K - 0.1) * Math.pow(e, 1.25); it.st.style.display = 'inline'; it.st.style.opacity = sm(0, 0.16, u) * (1 - sm(0.84, 1, u)); it.rect.setAttribute('fill', mix(colours[it.tone], TONE[it.tone], sm(0.3, 0.92, u)));
          it.cuts.forEach(function (c) { c.el.setAttribute('stroke-width', Math.max(0, 2 * (c.k * K - th)).toFixed(2)); }); it.fc.style.opacity = sm(0.76, 1, u); }
        else { it.fc.style.opacity = 1; it.st.style.display = 'none'; } });
      var a = sm(0, 700, ms); gls[0].style.transform = 'translateY(' + ((1 - a) * -26) + 'px)'; }   // the A lands
  return paintLetters;
}
