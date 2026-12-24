// SPDX-License-Identifier: MPL-2.0
// Build an isolated copy. The normal firmware never links an experiment.
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const language = process.argv[2];
if (!['c', 'rust', 'tinygo'].includes(language)) throw new Error('Expected c, rust, or tinygo');
const lab = import.meta.dirname;
const core = resolve(lab, '../..');
const project = join(lab, 'build', language);
const main = join(project, 'main');
const build = join(project, 'build');
mkdirSync(build, { recursive: true });
for (const name of ['main', 'sdkconfig.defaults', 'CMakeLists.txt']) {
  cpSync(join(core, 'firmware', name), join(project, name), { recursive: true });
}

function docker(command) {
  execFileSync('docker', ['run', '--rm', '--init', '--network', 'none', '--cap-drop', 'ALL',
    '--user', process.getuid() + ':' + process.getgid(), '-e', 'HOME=/tmp', '-e', 'USER=tasc',
    '-e', 'CMAKE_BUILD_PARALLEL_LEVEL=3', '-v', project + ':/project:ro',
    '-v', build + ':/project/build', '-v', join(core, 'tools/emulator') + ':/emulator:ro',
    'tasc-local/firmware:idf-6.1.1', 'sh', '-ec', command], { stdio: 'inherit' });
}

if (language === 'rust') {
  const target = 'xtensa-esp32s3-none-elf';
  execFileSync('cargo', ['build', '--locked', '-Zbuild-std=core', '--target', target,
    '--release', '--target-dir', join(build, 'cargo')], { cwd: join(lab, 'rust'), stdio: 'inherit' });
  copyFileSync(join(build, 'cargo', target, 'release/libnotes.a'), join(main, 'libnotes.a'));
}
if (language === 'tinygo') {
  const ir = join(build, 'notes.ll');
  execFileSync('tinygo', ['build', '-target=esp32s3-generic', '-scheduler=none', '-gc=none',
    '-panic=trap', '-opt=z', '-no-debug', '-o', ir, 'notes.go'], { cwd: join(lab, 'go'), stdio: 'inherit' });
  execFileSync('tinygo', ['clang', '-target', 'xtensa', '-mcpu=esp32s3', '-ffunction-sections',
    '-fdata-sections', '-Oz', '-c', ir, '-o', join(build, 'sections.o')], { stdio: 'inherit' });
  docker(`cd build
    xtensa-esp32s3-elf-ld -r --gc-sections -u notes_valid -u notes_decode -o tinygo.o sections.o
    xtensa-esp32s3-elf-objcopy --strip-unneeded tinygo.o notes-xtensa.o
    test -z "$(xtensa-esp32s3-elf-nm -u notes-xtensa.o)"
    xtensa-esp32s3-elf-ar rcs libnotes.a notes-xtensa.o`);
  copyFileSync(join(build, 'libnotes.a'), join(main, 'libnotes.a'));
}
if (language !== 'c') {
  const path = join(main, 'shell.c');
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('static bool valid_note');
  const end = source.indexOf('static void emit_note');
  if (start < 0 || end <= start) throw new Error('Check the firmware input boundary before comparing');
  const bridge = `
extern int notes_valid(const unsigned char *text, uint32_t len);
extern int notes_decode(const unsigned char *hex, uint32_t len, unsigned char *out);
static bool valid_note(const char *text)
{
    return notes_valid((const unsigned char *)text, strlen(text)) == 1;
}
static bool decode_note(const char *hex, char *out)
{
    return notes_decode((const unsigned char *)hex, strlen(hex), (unsigned char *)out) == 1;
}

`;
  writeFileSync(path, source.slice(0, start) + bridge + source.slice(end));
  appendFileSync(join(main, 'CMakeLists.txt'),
    '\ntarget_link_libraries(${COMPONENT_LIB} PRIVATE "${CMAKE_CURRENT_LIST_DIR}/libnotes.a")\n');
}
docker('node /emulator/smoke.mjs && xtensa-esp32s3-elf-nm -S build/tasc.elf | grep -E "notes_valid|notes_decode|valid_note|note_next"');
console.log(language, 'application bytes', statSync(join(build, 'tasc.bin')).size);
