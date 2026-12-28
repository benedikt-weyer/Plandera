const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const frontend = path.resolve(__dirname, '../frontend');
const config = getDefaultConfig(__dirname);

// The app shares the web app's client code (encryption, server client, offline
// layer, calendar rules) instead of keeping a second copy: `@/...` is
// apps/frontend, as in the web app itself.
config.watchFolders = [...(config.watchFolders ?? []), frontend];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
config.resolver.disableHierarchicalLookup = true;
config.resolver.unstable_enablePackageExports = true;

const replacements = {
  '@e2ee-lib/e2ee-auth/web': path.resolve(__dirname, 'src/platform/e2ee-auth.ts'),
  'libsodium-wrappers-sumo': path.resolve(__dirname, 'src/platform/libsodium.ts'),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (replacements[moduleName]) {
    return { type: 'sourceFile', filePath: replacements[moduleName] };
  }
  if (moduleName.startsWith('@/')) {
    return context.resolveRequest(context, path.join(frontend, moduleName.slice(2)), platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

// Translations: the web app's files and this app's own, read at build time.
// Metro would otherwise bundle them as files to load.
config.resolver.assetExts = config.resolver.assetExts.filter((extension) => extension !== 'yaml');
config.resolver.sourceExts = [...config.resolver.sourceExts, 'yaml'];
config.transformer.babelTransformerPath = path.resolve(__dirname, 'scripts/metro-transformer.js');

module.exports = withNativeWind(config, { input: './global.css' });
