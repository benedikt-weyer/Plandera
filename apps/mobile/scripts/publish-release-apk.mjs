// Uploads the APK from apps/mobile/dist/ to the Open App Store. The first upload
// creates the app, private; later ones add a version.
// OPEN_APP_STORE_UPLOAD_TOKEN: an API token that may read and upload. The GitLab
// runner gives it to every job.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { expo } = JSON.parse(await readFile(new URL('../app.json', import.meta.url), 'utf8'));
const { package: packageName, versionCode } = expo.android;
const versionName = expo.version;
const token = process.env.OPEN_APP_STORE_UPLOAD_TOKEN;
if (!token?.startsWith('oas_api_')) {
  throw new Error('OPEN_APP_STORE_UPLOAD_TOKEN is not an API token of the Open App Store.');
}

const api = 'https://app-store.benedikt-home.net/api';
const headers = { Authorization: `Bearer ${token}` };
const filename = `plandera-${versionName}-${versionCode}.apk`;
const apk = await readFile(new URL(`../dist/${filename}`, import.meta.url));
const sha256 = createHash('sha256').update(apk).digest('hex');

async function findApp() {
  const response = await fetch(`${api}/me/apps?q=${encodeURIComponent(packageName)}`, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Looking up the app returned HTTP ${response.status}.`);
  return (await response.json()).find((app) => app.package_name === packageName && app.is_owner === true);
}

/** True if there is nothing left to do. Builds are not byte for byte the same, so a rerun is fine. */
function isPublished(release) {
  if (!release || release.version_code < versionCode) return false;
  console.log(
    release.sha256 === sha256
      ? 'This APK is already in the store.'
      : `Nothing uploaded: the store already has version code ${release.version_code}. Raise version and versionCode in app.json for a new release.`,
  );
  return true;
}

async function publish() {
  const existing = await findApp();
  if (isPublished(existing?.latest_release)) return;

  const form = new FormData();
  form.set('file', new Blob([apk], { type: 'application/vnd.android.package-archive' }), filename);
  if (!existing) {
    form.set('name', expo.name);
    form.set('description', 'Calendar and to-dos in one place, end-to-end encrypted. Works offline and reminds you without the server knowing when.');
    form.set('is_public', 'false');
  }
  const response = await fetch(`${api}/apps/upload`, {
    method: 'POST',
    headers,
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(600_000),
  });
  if (response.status === 409 && isPublished((await findApp())?.latest_release)) return;
  if (response.status !== 201) throw new Error(`The upload returned HTTP ${response.status}: ${await response.text()}`);

  const { app, release } = await response.json();
  if (app?.package_name !== packageName || release?.version_code !== versionCode || release?.version_name !== versionName || release?.sha256 !== sha256) {
    throw new Error('The store has something other than the APK that was uploaded.');
  }
  console.log(`Published ${packageName} ${versionName} (version code ${versionCode}).`);
}

await publish();
