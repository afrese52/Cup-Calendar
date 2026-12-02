import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const URL_VARIABLE = 'EXPO_PUBLIC_SUPABASE_URL';
const KEY_VARIABLE = 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY';
const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));

const ALLOWED_PROFILE_DIFFERENCES = [
  {
    path: ['environment'],
    preview: 'preview',
    production: 'production',
  },
  {
    path: ['channel'],
    preview: 'preview',
    production: 'production',
  },
  {
    path: ['distribution'],
    preview: 'internal',
    production: 'store',
  },
  {
    path: ['android', 'buildType'],
    preview: 'apk',
    production: 'app-bundle',
  },
  {
    path: ['android', 'autoIncrement'],
    preview: undefined,
    production: 'versionCode',
  },
];

function mergeObjects(base, override) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value)
      && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      merged[key] = mergeObjects(base[key], value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function resolveProfile(profileName, profiles, resolved = new Map(), visiting = new Set()) {
  if (resolved.has(profileName)) return resolved.get(profileName);
  const profile = profiles[profileName];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error(`EAS-Buildprofil „${profileName}“ fehlt oder ist ungültig.`);
  }
  if (visiting.has(profileName)) {
    throw new Error(`Zyklische „extends“-Vererbung im EAS-Buildprofil „${profileName}“.`);
  }

  visiting.add(profileName);
  let result = {};
  if (profile.extends !== undefined) {
    if (typeof profile.extends !== 'string' || !profile.extends) {
      throw new Error(`„${profileName}.extends“ muss auf ein EAS-Buildprofil verweisen.`);
    }
    result = resolveProfile(profile.extends, profiles, resolved, visiting);
  }
  result = mergeObjects(result, profile);
  delete result.extends;
  visiting.delete(profileName);
  resolved.set(profileName, result);
  return result;
}

function getValueAtPath(object, path) {
  return path.reduce((value, key) => value?.[key], object);
}

function collectProfileDifferences(preview, production, path = [], differences = []) {
  const previewIsObject = preview !== null && typeof preview === 'object' && !Array.isArray(preview);
  const productionIsObject = production !== null && typeof production === 'object' && !Array.isArray(production);
  if (previewIsObject && productionIsObject) {
    for (const key of new Set([...Object.keys(preview), ...Object.keys(production)])) {
      collectProfileDifferences(preview[key], production[key], [...path, key], differences);
    }
  } else if (JSON.stringify(preview) !== JSON.stringify(production)) {
    differences.push(path.join('.'));
  }
  return differences;
}

export function getAndroidBuildProfileErrors(easConfig, appConfig) {
  const errors = [];
  let preview;
  let production;

  try {
    const profiles = easConfig?.build;
    preview = resolveProfile('preview', profiles);
    production = resolveProfile('production', profiles);
  } catch (error) {
    return [error.message];
  }

  const allowedPaths = new Set(ALLOWED_PROFILE_DIFFERENCES.map(({ path }) => path.join('.')));
  for (const path of collectProfileDifferences(preview, production)) {
    if (!allowedPaths.has(path)) {
      errors.push(`Gemeinsame Android-Build-Einstellung „${path}“ weicht zwischen preview und production ab.`);
    }
  }

  for (const { path, preview: expectedPreview, production: expectedProduction } of ALLOWED_PROFILE_DIFFERENCES) {
    const previewValue = getValueAtPath(preview, path);
    const productionValue = getValueAtPath(production, path);
    const setting = path.join('.');
    for (const [profileName, actual, expected] of [
      ['preview', previewValue, expectedPreview],
      ['production', productionValue, expectedProduction],
    ]) {
      if (actual !== expected) {
        const expectation = expected === undefined
          ? `darf nicht gesetzt sein`
          : `muss „${expected}“ sein`;
        errors.push(`Erlaubter Profilunterschied ist ungültig: „${profileName}.${setting}“ ${expectation}.`);
      }
    }
  }

  const expo = appConfig?.expo;
  if (typeof expo?.version !== 'string' || !expo.version.trim()) {
    errors.push('Die gemeinsame App-Version „expo.version“ fehlt in app.json.');
  }
  if (typeof expo?.android?.package !== 'string' || !expo.android.package.trim()) {
    errors.push('Die gemeinsame Android-App-Kennung „expo.android.package“ fehlt in app.json.');
  }
  if (!Number.isInteger(expo?.android?.versionCode) || expo.android.versionCode < 1) {
    errors.push('Der gemeinsame Android-Versionscode „expo.android.versionCode“ muss eine positive Ganzzahl sein.');
  }
  return errors;
}

function getConfiguredAndroidBuildProfileErrors() {
  const easConfig = JSON.parse(readFileSync(resolve(SCRIPT_DIRECTORY, '../eas.json'), 'utf8'));
  const appConfig = JSON.parse(readFileSync(resolve(SCRIPT_DIRECTORY, '../app.json'), 'utf8'));
  return getAndroidBuildProfileErrors(easConfig, appConfig);
}

function isProjectUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && url.pathname === '/'
      && url.hostname.includes('.')
      && url.hostname !== 'localhost'
      && !/[\s\\]/.test(value);
  } catch {
    return false;
  }
}

function isPublicKey(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;

  // Legacy anon JWTs are public client keys too. This is only a structural
  // check, not signature verification or proof of a working Supabase project.
  const parts = value.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    return false;
  }
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return header !== null && typeof header === 'object'
      && typeof header.alg === 'string' && header.alg.toLowerCase() !== 'none'
      && payload !== null && typeof payload === 'object'
      && payload.role === 'anon';
  } catch {
    return false;
  }
}

export function getBuildConfigurationErrors(env) {
  const errors = [];
  const url = env[URL_VARIABLE]?.trim() ?? '';
  const key = env[KEY_VARIABLE]?.trim() ?? '';

  if (!url) {
    errors.push(`${URL_VARIABLE} fehlt.`);
  } else if (!isProjectUrl(url)) {
    errors.push(`${URL_VARIABLE} muss eine HTTPS-Projektbasis ohne API-Pfad, Zugangsdaten oder Query-Parameter sein.`);
  }
  if (!key) {
    errors.push(`${KEY_VARIABLE} fehlt.`);
  } else if (!isPublicKey(key)) {
    errors.push(`${KEY_VARIABLE} muss ein öffentlicher Publishable-Key oder ein Legacy-JWT mit Rolle anon sein. Service-Role- und Secret-Keys sind nicht erlaubt.`);
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const errors = [
    ...getBuildConfigurationErrors(process.env),
    ...getConfiguredAndroidBuildProfileErrors(),
  ];
  if (errors.length) {
    console.error('[CupCal] Build abgebrochen: Buildkonfiguration ist ungültig.');
    for (const error of errors) console.error(`- ${error}`);
    console.error('Öffne im Expo-Dashboard Project → Environment variables und ergänze die fehlenden Variablen in der EAS-Umgebung des Profils (preview → preview, production → production). Replit-Servervariablen ersetzen diese Buildwerte nicht. Verwende nur die Supabase-Projektbasis und den öffentlichen Publishable-Key, niemals einen Service-Role- oder Secret-Key. Prüfe die Namen mit eas env:list <preview|production>.');
    process.exitCode = 1;
  } else {
    console.log('[CupCal] Öffentliche Supabase-Buildkonfiguration formal geprüft. Keine Verbindung oder Schlüsselgültigkeit bestätigt.');
  }
}
