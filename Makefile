PREFIX ?= $(HOME)/.local
BINDIR := $(PREFIX)/bin
APPDIR := $(PREFIX)/share/applications
ICONDIR := $(PREFIX)/share/icons/hicolor

build:
	cd src-tauri && cargo build --release

install: build
	install -Dm755 src-tauri/target/release/omp-studio $(BINDIR)/omp-studio
	install -Dm644 packaging/linux/omp-studio.desktop $(APPDIR)/omp-studio.desktop
	install -Dm644 src-tauri/icons/icon.png $(ICONDIR)/512x512/apps/omp-studio.png
	install -Dm644 src-tauri/icons/128x128.png $(ICONDIR)/128x128/apps/omp-studio.png
	install -Dm644 src-tauri/icons/32x32.png $(ICONDIR)/32x32/apps/omp-studio.png

uninstall:
	rm -f $(BINDIR)/omp-studio $(APPDIR)/omp-studio.desktop $(ICONDIR)/512x512/apps/omp-studio.png

package-linux: build
	./scripts/package-linux.sh 0.1.0

.PHONY: build install uninstall package-linux
