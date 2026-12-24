// Builds Align52's hand-drawn app icons, tray/menu-bar icons, and site favicons/nav mark
// from the checked-in generator under assets/brand/icon/tools/.
// Usage: node assets/brand/icon/tools/build.cjs
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

// Minimal 8-bit PNG decoder (RGB/RGBA, non-interlaced) for building DIB ICO entries and 24-bit BMPs.
function decodePng(buf) {
  if (buf.subarray(0, 8).compare(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) !== 0) {
    throw new Error('Expected PNG bytes');
  }
  let pos = 8;
  let w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const chunk = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`Unsupported PNG format: depth=${bitDepth} colorType=${colorType}`);
      }
    } else if (type === 'IDAT') {
      idat.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const recon = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const rowOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[rowOff + i];
      const a = i >= bpp ? recon[dstOff + i - bpp] : 0;
      const b = y > 0 ? recon[dstOff - stride + i] : 0;
      const c = (y > 0 && i >= bpp) ? recon[dstOff - stride + i - bpp] : 0;
      let v;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`Unsupported PNG filter ${filter}`);
      recon[dstOff + i] = v & 0xff;
    }
  }
  if (bpp === 4) return { w, h, rgba: recon };
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { w, h, rgba };
}

// Uncompressed 32-bit BGRA DIB + 1-bpp AND mask for ICO sub-images < 256 px (NSIS requires BMP/DIB, not PNG).
function pngToIcoDib(pngBuf) {
  const { w, h, rgba } = decodePng(pngBuf);
  const xorSize = w * h * 4;
  const andRow = Math.ceil(w / 32) * 4;
  const andSize = andRow * h;
  const dib = Buffer.alloc(40 + xorSize + andSize);
  dib.writeUInt32LE(40, 0);        // biSize
  dib.writeInt32LE(w, 4);          // biWidth
  dib.writeInt32LE(h * 2, 8);      // biHeight (XOR + AND)
  dib.writeUInt16LE(1, 12);        // biPlanes
  dib.writeUInt16LE(32, 14);       // biBitCount
  dib.writeUInt32LE(0, 16);        // biCompression = BI_RGB
  dib.writeUInt32LE(xorSize + andSize, 20); // biSizeImage
  for (let y = 0; y < h; y++) {
    const srcY = h - 1 - y;
    for (let x = 0; x < w; x++) {
      const s = (srcY * w + x) * 4;
      const d = 40 + (y * w + x) * 4;
      dib[d] = rgba[s + 2];        // B
      dib[d + 1] = rgba[s + 1];    // G
      dib[d + 2] = rgba[s];        // R
      dib[d + 3] = rgba[s + 3];    // A
      if (rgba[s + 3] === 0) {
        dib[40 + xorSize + y * andRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return dib;
}

// Standard 24-bit bottom-up uncompressed Windows BMP (for NSIS MUI2 sidebar & header images).
function pngToBmp24(pngBuf) {
  const { w, h, rgba } = decodePng(pngBuf);
  const rowBytes = Math.ceil((w * 3) / 4) * 4;
  const imgSize = rowBytes * h;
  const bmp = Buffer.alloc(14 + 40 + imgSize);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);       // bfOffBits
  bmp.writeUInt32LE(40, 14);       // biSize
  bmp.writeInt32LE(w, 18);
  bmp.writeInt32LE(h, 22);         // positive = bottom-up
  bmp.writeUInt16LE(1, 26);        // biPlanes
  bmp.writeUInt16LE(24, 28);       // biBitCount
  bmp.writeUInt32LE(0, 30);        // BI_RGB
  bmp.writeUInt32LE(imgSize, 34);
  for (let y = 0; y < h; y++) {
    const srcY = h - 1 - y;
    const rowOff = 54 + y * rowBytes;
    for (let x = 0; x < w; x++) {
      const s = (srcY * w + x) * 4;
      const d = rowOff + x * 3;
      bmp[d] = rgba[s + 2];
      bmp[d + 1] = rgba[s + 1];
      bmp[d + 2] = rgba[s];
    }
  }
  return bmp;
}

// Hybrid ICO container: uncompressed 32-bit DIB for < 256 px, PNG for 256 px (NSIS compatible).
function packHybridIco(entries) {
  return packIco(entries.map(({ size, png }) => ({
    size,
    png: size >= 256 ? png : pngToIcoDib(png),
  })));
}

const { exportSvgs } = require('./export.cjs');

const iconRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(iconRoot, '../../..');

// Standard PNG-in-ICO container (Vista+): embeds exact PNG bytes for every directory size.
function packIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach(({ size, png }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'align52-icon-build-'));
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'gen.cjs'), '--work', work], { stdio: 'inherit' });
    execFileSync(process.execPath, [path.join(__dirname, 'render.cjs'), path.join(work, 'jobs.json')], { stdio: 'inherit' });

    const count = exportSvgs(work);
    console.log(`Updated ${count} SVG sources in assets/brand/icon/svg-sources/`);

    const pngOf = (name) => path.join(work, 'png', name + '.png');
    const svgOf = (name) => path.join(work, 'svg', name + '.svg');

    // 1. macOS .icns + host/icons/icon.png (512px)
    const iconsDir = path.join(repoRoot, 'host/icons');
    const iconset = path.join(work, 'Align52.iconset');
    fs.mkdirSync(iconset, { recursive: true });
    const macFiles = [
      ['icon_16x16.png', 'mac-16'],
      ['icon_16x16@2x.png', 'mac-16@2x'],
      ['icon_32x32.png', 'mac-32'],
      ['icon_32x32@2x.png', 'mac-64'],
      ['icon_128x128.png', 'mac-128'],
      ['icon_128x128@2x.png', 'mac-256'],
      ['icon_256x256.png', 'mac-256'],
      ['icon_256x256@2x.png', 'mac-512'],
      ['icon_512x512.png', 'mac-512'],
      ['icon_512x512@2x.png', 'mac-1024'],
    ];
    for (const [dst, src] of macFiles) {
      fs.copyFileSync(pngOf(src), path.join(iconset, dst));
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(iconsDir, 'Align52.icns')], { stdio: 'inherit' });
    fs.copyFileSync(pngOf('mac-512'), path.join(iconsDir, 'icon.png'));
    console.log('Wrote host/icons/Align52.icns (10 iconset sizes) and host/icons/icon.png (512px)');

    // 2. Windows multi-size .ico (16, 20, 24, 32, 40, 48, 64, 256)
    const winSizes = [
      [16, 'win-16'],
      [20, 'win-20'],
      [24, 'win-24'],
      [32, 'win-32'],
      [40, 'win-20@2x'],
      [48, 'win-48'],
      [64, 'win-64'],
      [256, 'win-256'],
    ];
    const ico = packIco(winSizes.map(([size, src]) => ({ size, png: fs.readFileSync(pngOf(src)) })));
    fs.writeFileSync(path.join(iconsDir, 'icon.ico'), ico);
    console.log(`Wrote host/icons/icon.ico (${winSizes.map(([s]) => s).join(', ')} px)`);
    // 2b. NSIS installer/uninstaller .ico (uncompressed 32-bit DIB for 16..64 px, PNG for 256 px)
    //     and MUI2 wizard bitmaps: 164x314 sidebar (shaded A) and 150x57 header (wordmark) on #0a0a0b.
    const winEntries = winSizes.map(([size, src]) => ({ size, png: fs.readFileSync(pngOf(src)) }));
    const installerIco = packHybridIco(winEntries);
    fs.writeFileSync(path.join(iconsDir, 'installer.ico'), installerIco);
    const brandDir = path.join(repoRoot, 'assets/brand');
    const shadedASvg = fs.readFileSync(path.join(brandDir, 'shaded-a.svg'), 'utf8');
    const wordmarkSvg = fs.readFileSync(path.join(brandDir, 'wordmark-dark.svg'), 'utf8');
    const sidebarHtml = path.join(work, 'nsis-sidebar.html');
    const headerHtml = path.join(work, 'nsis-header.html');
    const sidebarPng = path.join(work, 'nsis-sidebar.png');
    const headerPng = path.join(work, 'nsis-header.png');
    fs.writeFileSync(sidebarHtml, `<!doctype html><meta charset=utf-8><style>
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:164px;height:314px;background:#0a0a0b;display:flex;align-items:center;justify-content:center;overflow:hidden}
      svg{width:82px;height:auto;display:block;transform:translateY(-22px)}
    </style>${shadedASvg}`);
    fs.writeFileSync(headerHtml, `<!doctype html><meta charset=utf-8><style>
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:150px;height:57px;background:#0a0a0b;display:flex;align-items:center;justify-content:center;overflow:hidden}
      svg{width:106px;height:auto;display:block}
    </style>${wordmarkSvg}`);
    const nsisJobs = path.join(work, 'nsis-jobs.json');
    fs.writeFileSync(nsisJobs, JSON.stringify([
      { src: sidebarHtml, out: sidebarPng, w: 164, h: 314, dsf: 1, transparent: false },
      { src: headerHtml, out: headerPng, w: 150, h: 57, dsf: 1, transparent: false },
    ]));
    execFileSync(process.execPath, [path.join(__dirname, 'render.cjs'), nsisJobs], { stdio: 'inherit' });
    fs.writeFileSync(path.join(iconsDir, 'nsis-sidebar.bmp'), pngToBmp24(fs.readFileSync(sidebarPng)));
    fs.writeFileSync(path.join(iconsDir, 'nsis-header.bmp'), pngToBmp24(fs.readFileSync(headerPng)));
    console.log('Wrote host/icons/installer.ico (DIB 16..64 + PNG 256), nsis-sidebar.bmp (164x314), nsis-header.bmp (150x57)');


    // 3. macOS menu bar templates (1x/2x) + Windows/Linux tray icons
    const trayDir = path.join(iconsDir, 'tray');
    fs.mkdirSync(trayDir, { recursive: true });
    fs.copyFileSync(pngOf('tpl-18'), path.join(trayDir, 'template-18.png'));
    fs.copyFileSync(pngOf('tpl-36'), path.join(trayDir, 'template-36.png'));
    for (const n of [16, 20, 24, 32]) {
      fs.copyFileSync(pngOf('tray-dark-' + n), path.join(trayDir, `dark-${n}.png`));
      fs.copyFileSync(pngOf('tray-light-' + n), path.join(trayDir, `light-${n}.png`));
    }
    console.log('Wrote host/icons/tray/template-{18,36}.png and {dark,light}-{16,20,24,32}.png');

    // 4. Site favicons + apple-touch-icon from hand-drawn small sizes
    const siteAssets = path.join(repoRoot, 'site/assets');
    fs.mkdirSync(siteAssets, { recursive: true });
    fs.copyFileSync(pngOf('win-16'), path.join(siteAssets, 'favicon-16.png'));
    fs.copyFileSync(pngOf('win-32'), path.join(siteAssets, 'favicon.png'));
    fs.writeFileSync(path.join(siteAssets, 'favicon.svg'), fs.readFileSync(svgOf('win-32'), 'utf8').trim() + '\n');
    fs.copyFileSync(pngOf('apple-touch-180'), path.join(siteAssets, 'apple-touch-icon.png'));
    console.log('Wrote site/assets/{favicon-16.png,favicon.png,favicon.svg,apple-touch-icon.png}');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main();
