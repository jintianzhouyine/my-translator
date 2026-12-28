import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// For a public release the two jobs' installers have already been downloaded to
// artifacts/. A manual Windows-only build stages its installer directly there.
const windowsOnly = process.argv[2] === '--windows-only';
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const { productName } = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
const output = 'artifacts';
if (windowsOnly) {
    const source = 'src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis';
    fs.mkdirSync(output, { recursive: true });
    for (const file of fs.readdirSync(source).filter(file => file.endsWith('.exe'))) {
        fs.copyFileSync(path.join(source, file), path.join(output, file));
    }
}

const expected = [`${productName}_${version}_x64-setup.exe`];
if (!windowsOnly) expected.unshift(`${productName}_${version}_aarch64.dmg`);
assert.deepEqual(fs.readdirSync(output).sort(), expected, 'Unexpected installer names, versions or platforms');

// Keep filenames identical in GitHub release assets, private artifacts and SHA256SUMS.
const checksums = expected.map(original => {
    const name = original.replaceAll(' ', '');
    const dest = path.join(output, name);
    fs.renameSync(path.join(output, original), dest);
    return `${createHash('sha256').update(fs.readFileSync(dest)).digest('hex')}  ${name}`;
});
fs.writeFileSync(path.join(output, 'SHA256SUMS'), checksums.join('\n') + '\n');
console.log(checksums.join('\n'));
