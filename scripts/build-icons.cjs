// Renders assets/icon.svg to assets/icon.png (512px) and assets/icon.ico (16-256px PNG entries) with Electron.
// Run: npx electron scripts/build-icons.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'assets');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

async function render(win, size) {
  await win.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(svg.replace(/width="512" height="512"/, `width="${size}" height="${size}"`))}; new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  return (await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })).toPNG();
}

/** ICO container with PNG-compressed entries (supported since Windows Vista). */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e); header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(png.length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(i => i.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 600, height: 600, frame: false, transparent: true, webPreferences: { offscreen: true } });
  win.webContents.setZoomFactor(1);
  await win.loadURL('data:text/html,<style>html,body{margin:0;background:transparent}svg{display:block}</style><body></body>');
  fs.writeFileSync(path.join(dir, 'icon.png'), await render(win, 512));
  const images = [];
  for (const size of SIZES) images.push({ size, png: await render(win, size) });
  fs.writeFileSync(path.join(dir, 'icon.ico'), ico(images));
  console.log('Wrote assets/icon.png and assets/icon.ico', SIZES.join(', '));
  app.quit();
});
