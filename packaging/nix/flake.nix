{
  description = "OMP Studio - unofficial desktop GUI for oh-my-pi (OMP)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f system);
    in {
      packages = forAll (system:
        let pkgs = import nixpkgs { inherit system; };
        in {
          default = pkgs.rustPlatform.buildRustPackage {
            pname = "omp-studio";
            version = "0.1.0";
            src = ../..;
            cargoLock.lockFile = ../../src-tauri/Cargo.lock;
            sourceRoot = "source/src-tauri";
            nativeBuildInputs = [ pkgs.pkg-config pkgs.cargo-tauri.hook ];
            buildInputs = [ pkgs.webkitgtk_4_1 pkgs.gtk3 pkgs.libsoup_3 pkgs.openssl ];
            postInstall = ''
              mkdir -p $out/share/applications $out/share/icons/hicolor/512x512/apps
              cp ../packaging/linux/omp-studio.desktop $out/share/applications/
              cp ../src-tauri/icons/icon.png $out/share/icons/hicolor/512x512/apps/omp-studio.png
            '';
            meta = with pkgs.lib; {
              description = "Unofficial desktop GUI for the oh-my-pi (OMP) coding agent harness";
              homepage = "https://github.com/sirruserror/omp-studio";
              license = licenses.asl20;
              platforms = platforms.linux;
              mainProgram = "omp-studio";
            };
          };
        });
      apps = forAll (system: { default = { type = "app"; program = "${self.packages.${system}.default}/bin/omp-studio"; }; });
    };
}
