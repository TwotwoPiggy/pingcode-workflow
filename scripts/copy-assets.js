import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const srcUi = path.join(rootDir, 'src', 'ui');
const distUi = path.join(rootDir, 'dist', 'ui');

if (fs.existsSync(srcUi)) {
  fs.mkdirSync(distUi, { recursive: true });
  fs.cpSync(srcUi, distUi, { recursive: true });
  console.log('✅ Static UI assets copied to dist/ui');
} else {
  console.warn('⚠️ src/ui directory not found, skipping asset copy');
}
