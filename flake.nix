{
  description = "Development shells and desktop app of Plandera";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    crane.url = "github:ipetkov/crane";
  };

  outputs = { nixpkgs, crane, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;

      # For building apps/mobile. The Android SDK is unfree and needs its license
      # accepted, and Google has no command-line tools for aarch64-linux.
      mobileShell = system:
        let
          pkgs = import nixpkgs {
            inherit system;
            config = {
              allowUnfree = true;
              android_sdk.accept_license = true;
            };
          };
          android = pkgs.androidenv.composeAndroidPackages {
            platformVersions = [ "36" ];
            # 36: the app itself; 35: the Android Gradle Plugin's default for native
            # modules that don't pin a version.
            buildToolsVersions = [ "36.0.0" "35.0.0" ];
            includeEmulator = true;
            includeSystemImages = true;
            systemImageTypes = [ "google_apis" ];
            abiVersions = [ (if system == "aarch64-darwin" then "arm64-v8a" else "x86_64") ];
            # Gradle cannot download these into the read-only Nix store. Keep in
            # sync with ndkVersion in react-native's gradle/libs.versions.toml.
            includeNDK = true;
            ndkVersions = [ "27.1.12297006" ];
            includeCmake = true;
            cmakeVersions = [ "3.22.1" ];
          };
          sdkRoot = "${android.androidsdk}/libexec/android-sdk";
        in
        pkgs.mkShell {
          packages = [ pkgs.nodejs_24 android.androidsdk pkgs.jdk17 ];
          ANDROID_HOME = sdkRoot;
          ANDROID_SDK_ROOT = sdkRoot;
          JAVA_HOME = "${pkgs.jdk17}/lib/openjdk";
          # The aapt2 that Gradle downloads does not run on NixOS
          GRADLE_OPTS = "-Dorg.gradle.project.android.aapt2FromMavenOverride=${sdkRoot}/build-tools/36.0.0/aapt2";
        };

      # What apps/desktop loads while it runs, for its window and the graphics card
      desktopLibs = pkgs: nixpkgs.lib.optionals pkgs.stdenv.isLinux (with pkgs; [
        wayland
        libxkbcommon
        vulkan-loader
        libGL
        libx11
        libxcursor
        libxi
        libxrandr
      ]);
    in {
      # nix build .#desktop, nix run .#desktop
      packages = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in {
          desktop = pkgs.callPackage ./apps/desktop/package.nix {
            craneLib = crane.mkLib pkgs;
            runtimeLibs = desktopLibs pkgs;
          };
        });

      devShells = forAllSystems (system:
        nixpkgs.lib.optionalAttrs (system != "aarch64-linux") { mobile = mobileShell system; } // (let
          pkgs = import nixpkgs { inherit system; };
        in {
          desktop = pkgs.mkShell {
            packages = with pkgs; [ rustc cargo rustfmt clippy rust-analyzer ];
            LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath (desktopLibs pkgs);
          };

          default = pkgs.mkShell {
            packages = with pkgs;
              [
                # Node.js and related tools for Next.js frontend
                nodejs_26
                pnpm
                typescript
                typescript-language-server

                # Rust toolchain for backend
                rustc
                cargo
                cargo-watch
                rustfmt
                clippy
                rust-analyzer

                # Database tools
                postgresql_15

                # Container tools
                docker
                docker-compose

                # System dependencies for Rust compilation
                pkg-config
                openssl
                openssl.dev

                # Additional build tools
                gcc

                # Useful development tools
                curl
                jq
                git
                wget
              ]
              ++ pkgs.lib.optionals pkgs.stdenv.isDarwin [ pkgs.libiconv ];

            RUST_LOG = "debug";
            PKG_CONFIG_PATH = "${pkgs.openssl.dev}/lib/pkgconfig:${pkgs.postgresql_15}/lib/pkgconfig";
            OPENSSL_DIR = "${pkgs.openssl.dev}";
            OPENSSL_LIB_DIR = "${pkgs.openssl.out}/lib";
            OPENSSL_INCLUDE_DIR = "${pkgs.openssl.dev}/include";

            shellHook = ''
              unset NODE_ENV

              if [ -f .env ]; then
                set -a
                . ./.env
                set +a
              fi

              export DATABASE_URL="postgres://''${POSTGRES_USER:-postgres}:''${POSTGRES_PASSWORD:-postgres}@localhost:''${POSTGRES_PORT:-5432}/''${POSTGRES_DB:-postgres}"
              export JWT_SECRET="''${JWT_SECRET:-dev-jwt-secret-key-for-local-development-only}"
              export VITE_BACKEND_URL="http://localhost:''${BACKEND_PORT:-3001}"
            '';
          };
        }));
    };
}