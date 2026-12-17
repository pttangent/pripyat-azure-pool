const fs = require('fs');
const path = require('path');
const esbuild = require('/home/hatch/workspace/threejs-kintsugi/node_modules/esbuild');

(async () => {
  const result = await esbuild.build({
    entryPoints: [path.join(__dirname, 'src/main.js')],
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
    target: 'es2020',
    legalComments: 'none',
    alias: {
      three: '/home/hatch/workspace/threejs-kintsugi/node_modules/three/build/three.module.js',
    },
  });
  const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = fs.readFileSync(path.join(__dirname, 'src/shell.html'), 'utf8')
    .replace('/*__BUNDLE__*/', () => script);
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outPath = outArg
    ? path.resolve(process.cwd(), outArg.split('=')[1])
    : path.join(__dirname, 'index.html');
  fs.writeFileSync(outPath, html);
  const bytes = Buffer.byteLength(html);
  const base64Chars = 4 * Math.ceil(bytes / 3);
  console.log(JSON.stringify({
    file: outPath,
    bytes,
    kb: +(bytes / 1024).toFixed(1),
    base64Chars,
    galleryLimit: 3000000,
    withinLimit: base64Chars < 3000000,
  }));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
