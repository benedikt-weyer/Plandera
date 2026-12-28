const upstream = require('@expo/metro-config/babel-transformer');
const yaml = require('js-yaml');

/** Turns a YAML file into a module, so that `import texts from './de.yaml'` works. */
module.exports.transform = (args) => {
  if (!args.filename.endsWith('.yaml')) {
    return upstream.transform(args);
  }
  return upstream.transform({
    ...args,
    filename: `${args.filename}.js`,
    src: `module.exports = ${JSON.stringify(yaml.load(args.src))};`,
  });
};
