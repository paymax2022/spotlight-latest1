import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getLocalUploadRoot, readLocalUpload, readLocalUploadRange, saveLocalUpload, statLocalUpload } from '../../../src/lib/storage/local-uploads';

const tempRoots: string[] = [];
const tempFiles: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'spotlight-local-uploads-'));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all([
    ...tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    ...tempFiles.splice(0).map((file) => rm(file, { force: true })),
  ]);
});

describe('local upload storage', () => {
  it('uses a persistent home directory outside the OS temp directory by default', () => {
    vi.stubEnv('LOCAL_UPLOAD_DIR', '');
    expect(getLocalUploadRoot()).toBe(path.join(os.homedir(), '.spotlight', 'registration-uploads'));
  });

  it('writes local files with private permissions', async () => {
    const root = path.join(await makeTempRoot(), 'uploads');
    const key = 'registration/user-1/photo.jpg';
    vi.stubEnv('LOCAL_UPLOAD_DIR', root);

    await saveLocalUpload(key, Buffer.from('photo'));

    expect(await readLocalUpload(key)).toEqual(Buffer.from('photo'));
    expect((await stat(path.join(root, 'registration', 'user-1'))).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(root, key))).mode & 0o777).toBe(0o600);
  });

  it('migrates existing temporary uploads into persistent storage on read', async () => {
    const temp = await makeTempRoot();
    const home = path.join(temp, 'home');
    const tempDir = path.join(temp, 'old-temp');
    const key = 'registration/user-2/photo.jpg';
    vi.stubEnv('HOME', home);
    vi.stubEnv('TMPDIR', tempDir);
    vi.stubEnv('LOCAL_UPLOAD_DIR', '');

    const legacyFile = path.join(os.tmpdir(), 'spotlight-registration-uploads', key);
    tempFiles.push(legacyFile);
    await mkdir(path.dirname(legacyFile), { recursive: true, mode: 0o700 });
    await writeFile(legacyFile, Buffer.from('legacy photo'), { mode: 0o600 });

    await expect(readLocalUpload(key)).resolves.toEqual(Buffer.from('legacy photo'));
    await expect(readFile(path.join(home, '.spotlight', 'registration-uploads', key)))
      .resolves.toEqual(Buffer.from('legacy photo'));
  });

  // WHY THIS IS SEPARATE FROM THE TEST ABOVE. `readLocalUpload` learned the old
  // temp root; the beat and song readers never did. They go through
  // `statLocalUpload` (does the object exist, and how big is it?) and
  // `readLocalUploadRange` (which slice to stream), so an edition whose beat was
  // written before the default moved stayed invisible to exactly the one surface
  // that hands the file to an applicant — the download answered 404 "Audio not
  // available" for bytes that were sitting on the disk a few directories away.
  // All three entry points have to agree on where an object lives.
  it('the ranged audio readers see an object left in the old temp root', async () => {
    const temp = await makeTempRoot();
    const home = path.join(temp, 'home');
    const tempDir = path.join(temp, 'old-temp');
    const key = 'openmic-beats/contest-1/beat-1.mp3';
    vi.stubEnv('HOME', home);
    vi.stubEnv('TMPDIR', tempDir);
    vi.stubEnv('LOCAL_UPLOAD_DIR', '');

    const legacyFile = path.join(os.tmpdir(), 'spotlight-registration-uploads', key);
    tempFiles.push(legacyFile);
    await mkdir(path.dirname(legacyFile), { recursive: true, mode: 0o700 });
    await writeFile(legacyFile, Buffer.alloc(1234, 9), { mode: 0o600 });

    await expect(statLocalUpload(key)).resolves.toEqual({ sizeBytes: 1234 });

    const slice = await readLocalUploadRange(key, { start: 0, end: 99 });
    expect(slice?.buffer.byteLength).toBe(100);
    expect(slice?.totalBytes).toBe(1234);

    // Serving the bytes is only half of it. The temp directory is the location
    // that already failed once, so a ranged read has to promote the object the
    // same way `readLocalUpload` does — otherwise the beat plays today and 404s
    // again the next time the OS or the container cleans up.
    await expect(readFile(path.join(home, '.spotlight', 'registration-uploads', key)))
      .resolves.toEqual(Buffer.alloc(1234, 9));
  });
});

// Why a whole block exists for one function: `resolveLocalPath` is the only thing
// between a URL path segment and `fs.writeFile`, and the seven CodeQL path-injection
// alerts #269-#275 sat on its module because nothing proved the guard worked. Every key below is
// one the retrieval routes actually receive (`app/api/*/uploads/[fileKey]` base64url-
// decodes the segment and hands it straight here), and the assertion is the contract:
// refuse, do not write, do not read, do not leak existence.
describe('local upload key containment', () => {
  async function rootWithSecretOutside(): Promise<{ root: string; secret: string }> {
    const base = await makeTempRoot();
    const root = path.join(base, 'uploads');
    const secret = path.join(base, 'outside-the-root.txt');
    vi.stubEnv('LOCAL_UPLOAD_DIR', root);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFile(secret, Buffer.from('do-not-read'), { mode: 0o600 });
    tempRoots.push(root);
    return { root, secret };
  }

  const rejectedKeys = [
    ['parent escape', '../outside.txt'],
    ['nested parent escape', 'registration/../../outside.txt'],
    ['absolute path', '/etc/passwd'],
    ['home-relative', '~/outside.txt'],
    ['windows drive', 'C:\\outside\\secret.txt'],
    ['NUL byte', 'registration/x\0.jpg'],
    ['empty key', ''],
    ['current directory', '.'],
    ['parent directory', '..'],
    ['over-long key', `registration/${'a'.repeat(2000)}.jpg`],
  ] as const;

  it.each(rejectedKeys)('refuses to write a %s', async (_label, key) => {
    const { root } = await rootWithSecretOutside();
    await expect(saveLocalUpload(key, Buffer.from('payload'))).rejects.toThrow('Invalid upload key');
    expect(await readFile(path.join(root, 'outside.txt')).catch(() => null)).toBeNull();
  });

  it.each(rejectedKeys)('refuses to read a %s', async (_label, key) => {
    await rootWithSecretOutside();
    await expect(readLocalUpload(key)).resolves.toBeNull();
    await expect(statLocalUpload(key)).resolves.toBeNull();
    await expect(readLocalUploadRange(key, { start: 0, end: 10 })).resolves.toBeNull();
  });

  it('a root-equal key never reaches the parent directory of the sandbox', async () => {
    // The old guard allowed `target === absoluteRoot`, so `.` resolved to the root
    // itself and the write path then chmod'ed and tried to write `path.dirname(root)`.
    const { root } = await rootWithSecretOutside();
    await expect(saveLocalUpload('.', Buffer.from('payload'))).rejects.toThrow('Invalid upload key');
    await expect(saveLocalUpload('', Buffer.from('payload'))).rejects.toThrow('Invalid upload key');
    expect(await stat(path.dirname(root)).then((s) => s.isDirectory())).toBe(true);
  });

  it('refuses an object whose path leaves the root through a symlink', async () => {
    const { root, secret } = await rootWithSecretOutside();
    const linkedDir = path.join(root, 'registration', 'user-1');
    await mkdir(linkedDir, { recursive: true, mode: 0o700 });
    await symlink(path.dirname(secret), path.join(root, 'registration', 'escape'));
    const key = 'registration/escape/outside-the-root.txt';

    await expect(readLocalUpload(key)).resolves.toBeNull();
    await expect(statLocalUpload(key)).resolves.toBeNull();
    await expect(saveLocalUpload(key, Buffer.from('overwrite'))).rejects.toThrow('Invalid upload key');
    expect(await readFile(secret)).toEqual(Buffer.from('do-not-read'));
  });

  it('still serves an ordinary nested key, and one whose root is reached through a symlink', async () => {
    const base = await makeTempRoot();
    const realRoot = path.join(base, 'real-uploads');
    await mkdir(realRoot, { recursive: true, mode: 0o700 });
    const linkedRoot = path.join(base, 'linked-uploads');
    await symlink(realRoot, linkedRoot);
    vi.stubEnv('LOCAL_UPLOAD_DIR', linkedRoot);

    const key = 'registration/user-2/8f4c1d2a-0000-4000-8000-000000000001.jpg';
    await saveLocalUpload(key, Buffer.from('photo'));
    await expect(readLocalUpload(key)).resolves.toEqual(Buffer.from('photo'));
    await expect(statLocalUpload(key)).resolves.toEqual({ sizeBytes: 5 });
    // Written through the symlinked root, found under the real one — containment
    // compares realpath against realpath, so this must not regress into a 404.
    expect(await readFile(path.join(realRoot, key))).toEqual(Buffer.from('photo'));
  });
});
