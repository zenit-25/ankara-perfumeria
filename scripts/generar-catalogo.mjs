// Genera public/nk-system2/catalogo.json (código, nombre y casa de cada fragancia) a partir
// de src/app/data/perfumes.ts, para buscar esencias en el panel privado.
// Se ejecuta antes de compilar: node scripts/generar-catalogo.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const fuente = readFileSync(join(raiz, 'src/app/data/perfumes.ts'), 'utf8');

const inicio = fuente.indexOf('export const FRAGANCIAS');
const fin = fuente.indexOf('\n];', inicio);
if (inicio < 0 || fin < 0) throw new Error('No encontré FRAGANCIAS en perfumes.ts');
const bloque = fuente.slice(inicio, fin);

const str = String.raw`'((?:\\.|[^'\\])*)'`;
const leer = (obj, campo) => {
  const m = obj.match(new RegExp(String.raw`\b${campo}:\s*${str}`));
  return m ? m[1].replace(/\\(.)/g, '$1') : null;
};

// Cada fragancia empieza con "{\n    nombre:" dentro del arreglo.
const catalogo = bloque
  .split(/\n  \{\s*\n/)
  .slice(1)
  .map(obj => ({ codigo: leer(obj, 'codigo'), nombre: leer(obj, 'nombre'), casa: leer(obj, 'casa') }))
  .filter(f => f.nombre);

const destino = join(raiz, 'public/nk-system2/catalogo.json');
mkdirSync(dirname(destino), { recursive: true });
writeFileSync(destino, JSON.stringify(catalogo));
console.log(`Catálogo del panel: ${catalogo.length} fragancias → public/nk-system2/catalogo.json`);
