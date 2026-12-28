const { withAndroidColors, withAndroidColorsNight, withAndroidStyles, AndroidConfig } = require('expo/config-plugins');

/** Colours what Android draws itself, such as the date and time pickers. */
module.exports = function withAccentColor(config, { light, dark }) {
  const setColor = (value) => (mod) => {
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, { name: 'accent', value });
    return mod;
  };
  config = withAndroidColors(config, setColor(light));
  config = withAndroidColorsNight(config, setColor(dark));
  return withAndroidStyles(config, (mod) => {
    mod.modResults = AndroidConfig.Styles.assignStylesValue(mod.modResults, {
      add: true,
      name: 'colorAccent',
      value: '@color/accent',
      parent: AndroidConfig.Styles.getAppThemeGroup(),
    });
    return mod;
  });
};
