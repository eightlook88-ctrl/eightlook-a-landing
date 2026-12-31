// Builds ../3d/planner-3d.min.js from view3d.src.js + three.js (tree-shaken, minified, ES module).
// Run from a folder that has the pinned tools installed (NOT inside the site repo):
//   npm install three@0.188.0 esbuild@0.25
//   node <path>/business/planner/dev/build-3d.mjs <that folder>/node_modules
// Then copy node_modules/three/LICENSE to ../3d/three-LICENSE.txt if the three version changed.
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nm = path.resolve(process.argv[2] || path.join(process.cwd(), 'node_modules'));
const require = createRequire(path.join(nm, 'noop.js'));
const esbuild = require('esbuild');
const threePkg = JSON.parse(fs.readFileSync(path.join(nm, 'three', 'package.json'), 'utf8'));
if (threePkg.version !== '0.188.0') console.warn('three version is ' + threePkg.version + ' (pinned 0.188.0)');

const out = path.join(here, '..', '3d', 'planner-3d.min.js');
await esbuild.build({
  entryPoints: [path.join(here, 'view3d.src.js')],
  bundle: true, format: 'esm', minify: true, treeShaking: true, target: ['es2020'],
  nodePaths: [nm], outfile: out, legalComments: 'none',
  banner: { js: '/* EightLook Smart Planner 3D view. Includes three.js r' + threePkg.version.split('.')[1] + ' (MIT, https://threejs.org, licence: three-LICENSE.txt). */' }
});
fs.copyFileSync(path.join(nm, 'three', 'LICENSE'), path.join(here, '..', '3d', 'three-LICENSE.txt'));
console.log('built', out, fs.statSync(out).size, 'bytes');
