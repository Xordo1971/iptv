// Monta la carpeta www/ de la app de Android: la interfaz móvil (src/) más el código compartido con la
// app de escritorio (lectura de listas, guía EPG, pantalla de arranque, icono y fuentes).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, '..');
const root = path.resolve(mobile, '..');
const www = path.join(mobile, 'www');

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(path.join(www, 'assets', 'fonts'), { recursive: true });
const copy = (from, to) => fs.copyFileSync(from, path.join(www, to));

for (const f of fs.readdirSync(path.join(mobile, 'src'))) copy(path.join(mobile, 'src', f), f);
for (const f of ['sources.js', 'epg.js', 'xmltv.js', 'splash.js']) copy(path.join(root, 'renderer', f), f);
copy(path.join(root, 'assets', 'icon.png'), 'assets/icon.png');
for (const f of ['Montserrat-Regular.ttf', 'Montserrat-Bold.ttf']) copy(path.join(root, 'assets', 'fonts', f), 'assets/fonts/' + f);
copy(path.join(mobile, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), 'capacitor.js');
console.log('www/ lista:', fs.readdirSync(www).join(', '));
