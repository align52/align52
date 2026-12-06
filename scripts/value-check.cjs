// Craft rules 2, 3, 5 and 10. A new literal in a component must fail the gate.
// “Package 30”, point 1: Prism's drawings, signs, effects and tray name no colour of their own.
const assert = require('node:assert/strict');
const { files, source, styles, clean, finish } = require('./craft-source.cjs');
const measure = /^(?:gap|(?:row|column)-gap|(?:margin|padding)(?:-[a-z-]+)?|border(?:-[a-z-]+)?-radius|z-index)$/;
const timed = /^(?:transition|animation)(?:-(?:delay|duration|timing-function))?$/;
function violation(prop, value) {
  value = clean(value);
  if (measure.test(prop)) {
    if (/(?:^|[^-\w.])-?(?:\d*\.)?\d+(?:px|rem|em)\b/.test(value)) return true;
    if (prop === 'z-index' && /^-?\d+$/.test(value)) return true;
    if ((prop.includes('radius') || prop.includes('gap')) && /\d%/.test(value)) return true;
  }
  return (
    timed.test(prop) &&
    /(?:^|[^\w-])(?:[\d.]+m?s\b|ease(?:-in-out|-in|-out)?\b|cubic-bezier\(|linear(?:\b|\()|steps\()/.test(
      value.replace(/var\(--[\w-]+\)/g, ''),
    )
  );
}
assert(
  violation('gap', '4px') &&
    violation('z-index', '0') &&
    violation('transition', 'transform .2s ease') &&
    !violation('gap', 'var(--sp1)'),
);
const craftName = /--(?:sp\d+|r\d+|r-[\w-]+|t-[\w-]+|layer-[\w-]+|ease(?:-[\w-]+)?|spring(?:-[\w-]+)?)(?![\w-])/g;
const defined = new Set([...source('tokens.css').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
const issues = [];
for (const [name,value] of Object.entries({raised:'#111114',fg:'#f5f5f7',fg2:'#afb0b8',line2:'#37383f','lit-ice':'#9cc4f8',patina:'#7fd69c',asks:'#f7b65c'})) {
  assert.ok(source('tokens.css').includes('--'+name+':'+value+';'), 'Chosen surface token '+name);
}
for (const file of files) {
  for (const [name] of source(file).matchAll(craftName)) {
    if (!defined.has(name)) issues.push(file + ' uses undefined ' + name);
  }
}
let count = 0;
for (const [file, css] of styles()) {
  if (file === 'tokens.css') continue;
  css.walkDecls((d) => {
    if (!measure.test(d.prop) && !timed.test(d.prop)) return;
    count++;
    if (violation(d.prop, d.value)) issues.push(file + ':' + d.source.start.line + ' ' + d.toString());
  });
}
for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
  for (const m of source(file).matchAll(
    /\b(gap|rowGap|columnGap|zIndex|borderRadius|padding(?:Left|Right|Top|Bottom)?|margin(?:Left|Right|Top|Bottom)?|easing|duration)\s*:\s*(['"`][^'"`\n]*['"`]|-?[\d.]+(?=\s*[,}]))/g,
  )) {
    const value = m[2].replace(/^['"`]|['"`]$/g, '');
    if (
      violation(
        m[1].replace(/[A-Z]/g, (s) => '-' + s.toLowerCase()),
        value,
      ) ||
      (['duration', 'easing'].includes(m[1]) && !value.includes('--')) ||
      (value !== '0' && /^-?[\d.]+$/.test(value))
    )
      issues.push(file + ' ' + m[0]);
  }
}
const colour = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/i;
assert(colour.test('fill:#9bcba7') && colour.test('rgb(0 0 0/.5)') && !colour.test('color-mix(in oklch,var(--patina),var(--bloom-ice))') && !colour.test('url(#prism-glow)'.replace(/url\(#[\w-]+\)/g, '')));
for (const file of files.filter((f) => /^(?:prism|drawings|signs)[\\/]|tool-tray\.css$/.test(f))) {
  source(file)
    .split('\n')
    .forEach((line, n) => {
      // An id inside url(#…) or getElementById is a name, and a comment may cite a value.
      const code = clean(line).replace(/url\(#[\w-]+\)|'#' \+|#prism-[\w-]+|\/\/.*$/g, '');
      if (colour.test(code)) issues.push(file + ':' + (n + 1) + ' names a colour outside tokens.css');
    });
}
finish('Named values', issues, count + ' CSS declarations and inline styles');
