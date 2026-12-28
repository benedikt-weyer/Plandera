# The desktop app as a Nix package, built with crane: the dependencies are a
# build of their own, so a change to the app only builds the app again.
{
  lib,
  stdenv,
  craneLib,
  makeWrapper,
  makeDesktopItem,
  copyDesktopItems,
  # Loaded while the app runs, not linked
  runtimeLibs ? [ ],
}:

let
  common = {
    pname = "plandera";
    version = (lib.importTOML ./Cargo.toml).workspace.package.version;
    src = lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.unions [
        ./Cargo.toml
        ./Cargo.lock
        ./core
        ./app
      ];
    };
    strictDeps = true;
    cargoExtraArgs = "--package plandera-desktop";
    # The tests need time zones and fonts; run them with `cargo test`
    doCheck = false;
  };
in
craneLib.buildPackage (common // {
  cargoArtifacts = craneLib.buildDepsOnly common;
  nativeBuildInputs = [ makeWrapper ] ++ lib.optionals stdenv.isLinux [ copyDesktopItems ];

  desktopItems = [
    (makeDesktopItem {
      name = "plandera";
      desktopName = "Plandera";
      genericName = "Calendar and To-dos";
      comment = "Calendar and to-dos, readable only by you";
      exec = "plandera";
      icon = "plandera";
      categories = [ "Office" "Calendar" ];
      startupWMClass = "plandera";
      extraConfig = {
        "GenericName[de]" = "Kalender und Aufgaben";
        "Comment[de]" = "Kalender und Aufgaben, nur für Sie lesbar";
        "GenericName[es]" = "Calendario y tareas";
        "Comment[es]" = "Calendario y tareas que solo usted puede leer";
      };
    })
  ];

  postInstall = lib.optionalString stdenv.isLinux ''
    install -Dm644 app/assets/plandera-icon.svg $out/share/icons/hicolor/scalable/apps/plandera.svg
  '';

  # Vulkan first: on some drivers looking for OpenGL crashes. Without Vulkan
  # the app draws without the graphics card.
  postFixup = lib.optionalString (runtimeLibs != [ ]) ''
    wrapProgram $out/bin/plandera \
      --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath runtimeLibs} \
      --set-default WGPU_BACKEND vulkan
  '';

  meta = {
    description = "Plandera for the desktop";
    mainProgram = "plandera";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
})
